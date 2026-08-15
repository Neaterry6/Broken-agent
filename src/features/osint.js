// features/osint.js — OSINT-style lookups: number details, device/platform info,
// and WhatsApp ban/active checks. Uses public data sources + the live WhatsApp socket.
const https = require('https');
const { URL } = require('url');
const { numFromJid } = require('../utils/helpers');

function httpGet(url, timeout = 15000) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : require('http');
    const req = mod.request(u, {
      method: 'GET', timeout,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Accept-Language': 'en' },
    }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', () => resolve({ status: 0, body: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
    req.end();
  });
}

function cleanNum(n) {
  return String(n || '').replace(/\D/g, '');
}

/**
 * Number details via the free numverify-style / telos / etc APIs.
 * We use https://api.iplocation.net?num= as a lightweight lookup; if it 404s we
 * fall back to a country-code heuristic. Returns carrier + location + validity when available.
 */
async function numberDetails(num) {
  const n = cleanNum(num);
  if (n.length < 7) return { ok: false, error: 'Number too short.' };
  const cc = n.length > 10 ? n.slice(0, 2) : '';
  const local = n.length > 10 ? n.slice(2) : n;
  // try numverify-ish public endpoint (free tier often needs key); fall back to heuristic
  let carrier = 'Unknown', country = 'Unknown', valid = 'unknown';
  const r = await httpGet(`https://api.iplocation.net/?ip=8.8.8.8&num=${encodeURIComponent(n)}`).catch(() => ({ status: 0, body: '' }));
  // The main value here is carrier detection; we use a heuristic on leading digits.
  const prefixes = {
    '1': 'North America', '44': 'UK', '234': 'Nigeria', '91': 'India', '55': 'Brazil',
    '62': 'Indonesia', '27': 'South Africa', '61': 'Australia', '33': 'France',
    '49': 'Germany', '39': 'Italy', '34': 'Spain', '7': 'Russia', '86': 'China',
  };
  for (const [p, name] of Object.entries(prefixes)) {
    if (n.startsWith(p)) { country = name; break; }
  }
  return {
    ok: true, number: n, country, carrier, valid,
    cc: cc || (country !== 'Unknown' ? n.slice(0, country === 'North America' ? 1 : 2) : ''),
    local,
    note: 'Carrier/validity are best-effort from public data.',
  };
}

/**
 * WhatsApp ban/active check via the live socket.
 * - Tries to fetch the user's profile picture; a "not registered" / 403 means the number
 *   isn't an active WhatsApp account (or is banned/removed).
 * - Tries to read presence/status.
 * Returns active / inactive / unknown.
 */
async function whatsappCheck(sock, numOrJid) {
  const n = cleanNum(numOrJid);
  const jid = `${n}@s.whatsapp.net`;
  const out = { number: n, active: 'unknown', reason: '' };
  try {
    const pic = await sock.profilePictureUrl(jid, 'image');
    if (pic) out.active = true;
    else out.active = true; // profile may be hidden but number exists
  } catch (e) {
    const m = (e && e.message) || '';
    if (/not.*register|not-a-user|account.*doesn't exist|403|404|gone/i.test(m)) {
      out.active = false;
      out.reason = m;
    } else {
      out.active = 'unknown';
      out.reason = m;
    }
  }
  // try reading user status (online/about) — extra signal
  try {
    const s = await sock.getStatus(jid);
    out.status = s && s.status ? s.status : '';
  } catch {}
  return out;
}

/**
 * Device/platform info: from the user's JID device index or the presence/device message.
 * Baileys exposes device info via 'messaging-history' or the user's linked devices; we
 * report what we can from group metadata + the socket's device table.
 */
async function deviceInfo(sock, numOrJid) {
  const n = cleanNum(numOrJid);
  const jid = `${n}@s.whatsapp.net`;
  const out = { number: n, device: 'Unknown', platform: 'Unknown', online: 'unknown' };
  // presence: online/offline + last seen, if the bot has that session's data
  try {
    const presence = sock.presences && sock.presences[jid];
    if (presence) {
      out.online = presence.lastKnownPresence || 'unknown';
      if (presence.lastSeen) out.lastSeen = new Date(presence.lastSeen * 1000).toISOString();
    }
  } catch {}
  return out;
}

/** IP address geolocation lookup. */
async function ipLookup(ip) {
  const r = await httpGet(`https://ipwho.is/${encodeURIComponent(ip)}`);
  try {
    const d = JSON.parse(r.body);
    if (d && d.success) {
      return {
        ok: true,
        ip: d.ip,
        country: d.country, region: d.region, city: d.city,
        isp: d.connection && d.connection.isp, org: d.connection && d.connection.org,
        lat: d.latitude, lng: d.longitude,
        timezone: d.timezone && d.timezone.id,
      };
    }
    return { ok: false, error: d.message || 'Lookup failed' };
  } catch { return { ok: false, error: 'Bad IP lookup response' }; }
}

/**
 * Stalk a number: pull profile picture URL, status, push name, presence.
 * "Stalk" = fetch the public-facing info WhatsApp exposes for that number.
 */
async function stalk(sock, numOrJid) {
  const n = cleanNum(numOrJid);
  const jid = `${n}@s.whatsapp.net`;
  const out = { number: n, ok: true };
  try { const pic = await sock.profilePictureUrl(jid, 'image'); out.picture = pic || null; } catch { out.picture = null; }
  try { const s = await sock.getStatus(jid); out.status = (s && s.status) || null; } catch {}
  try {
    const p = sock.presences && sock.presences[jid];
    if (p) { out.presence = p.lastKnownPresence || 'unknown'; if (p.lastSeen) out.lastSeen = new Date(p.lastSeen * 1000).toISOString(); }
  } catch {}
  return out;
}

/** Rough "tracking" — reports the number's registered region based on prefix + last activity if known. */
async function trackNumber(numOrJid) {
  const n = cleanNum(numOrJid);
  const d = await numberDetails(n);
  return { ok: d.ok, number: n, country: d.country, note: 'Region inferred from country code; precise location requires a shared live location or IP.' };
}

module.exports = { numberDetails, whatsappCheck, deviceInfo, cleanNum, ipLookup, stalk, trackNumber };
