// features/scrapers.js — ported third-party scrapers wired into bot commands.
// Sources: temp-mail.io (temp mail), gitroasted.netlify.app (github roaster).
// These use public HTTP endpoints. We keep the author attribution.
const https = require('https');
const { URL } = require('url');

function httpRequest(method, url, { headers = {}, form } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : require('http');
    const opts = {
      method, hostname: u.hostname, path: u.pathname + u.search, headers: { 'User-Agent': 'Mozilla/5.0', ...headers },
    };
    const req = mod.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', () => resolve({ status: 0, body: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
    req.setTimeout(20000);
    if (form) req.write(form);
    req.end();
  });
}

/** temp-mail: generate a disposable inbox. */
async function createTempMail() {
  const r = await httpRequest('POST', 'https://api.internal.temp-mail.io/api/v3/email/new', {
    headers: { 'Content-Type': 'application/json' },
    form: JSON.stringify({}),
  });
  try {
    const d = JSON.parse(r.body);
    if (d.email) {
      return { ok: true, email: d.email, password: d.password || null };
    }
    return { ok: false, error: d.error || 'No email returned' };
  } catch { return { ok: false, error: 'Bad response from temp-mail' }; }
}

/** Fetch messages for a temp-mail inbox. */
async function getTempMailMessages(email) {
  const r = await httpRequest('GET', `https://api.internal.temp-mail.io/api/v3/email/${encodeURIComponent(email)}/messages`, {});
  try {
    const d = JSON.parse(r.body);
    return { ok: true, messages: d || [] };
  } catch { return { ok: false, error: 'Could not fetch messages' }; }
}

/** github roaster via gitroasted.netlify.app (next-action RSC endpoint). */
async function gitRoast(username) {
  if (!username) return { ok: false, error: 'Username required' };
  // gitroasted posts to an internal next-action; if the endpoint 404s we return a friendly message.
  const body = `["${username}",["$K1"]]`;
  const r = await httpRequest('POST', 'https://gitroasted.netlify.app/', {
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'next-action': '60979563fdacfbf45d1dd085c7c1d7a5b76edf9ebe', Origin: 'https://gitroasted.netlify.app', Referer: 'https://gitroasted.netlify.app/' },
    form: body,
  });
  // Best-effort: extract any readable roast text
  const text = (r.body || '').replace(/\\n/g, '\n');
  const m = text.match(/\\"roast\\":\\"([^\\"]+)\\"|roast[^a-zA-Z0-9]{0,10}([A-Z][^<>{}]{20,500})/i);
  if (m && m[1]) return { ok: true, roast: m[1] };
  if (r.body && r.body.length > 40) return { ok: true, raw: r.body.slice(0, 800) };
  return { ok: false, error: 'Could not roast (service unreachable)' };
}

/**
 * Design extractor (design-extractor.com) — pull colors, typography, styles from a URL.
 * Ported from the shared scraper source (author: Ryusei Hoshino).
 */
async function extractDesign(url) {
  const sessionId = require('crypto').randomBytes(16).toString('hex');
  const uas = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/151.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/151.0.0.0 Safari/537.36',
  ];
  const ua = uas[Math.floor(Math.random() * uas.length)];
  const H = { 'Content-Type': 'application/json', Origin: 'https://www.design-extractor.com', Referer: 'https://www.design-extractor.com/', 'User-Agent': ua };
  const r1 = await httpRequest('POST', 'https://www.design-extractor.com/api/extract', { headers: H, form: JSON.stringify({ url }) });
  let job;
  try { job = JSON.parse(r1.body); } catch { return { ok: false, error: 'Could not start extraction' }; }
  if (!job || !job.slug) return { ok: false, error: job && job.error || 'No job id' };
  // poll
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const rs = await httpRequest('GET', `https://www.design-extractor.com/api/extract/s/${job.slug}`, { headers: { 'User-Agent': ua, Referer: 'https://www.design-extractor.com/' } });
    let st;
    try { st = JSON.parse(rs.body); } catch { continue; }
    if (st.status === 'completed' && st.result) return { ok: true, result: st.result };
    if (st.status === 'failed') return { ok: false, error: st.error || 'Extraction failed' };
  }
  return { ok: false, error: 'Timed out waiting for extraction' };
}

module.exports = { createTempMail, getTempMailMessages, gitRoast, extractDesign };
