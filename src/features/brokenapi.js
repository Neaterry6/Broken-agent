// features/brokenapi.js — helpers for the BROKEN APIs (play/lyrics/music/search).
// Link/metadata only — no audio download or redistribution.
const https = require('https');
const { URL } = require('url');

const PLAY_BASE = 'https://broken-api-production-31d5.up.railway.app';
const API_BASE = 'https://api.brokenvzn.de5.net';

function httpJson(url, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : require('http');
    const req = mod.request(u, { method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, timeout }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch { resolve({ ok: false, error: 'bad json', raw: data.slice(0, 300) }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}

/** Search a song via the play API. Returns { ok, title, id, url, thumbnail, duration }. */
async function searchSong(query) {
  const d = await httpJson(`${PLAY_BASE}/api/play/yt?q=${encodeURIComponent(query)}`);
  if (!d || d.ok !== true) return { ok: false, error: d?.error || 'no result' };
  return d;
}

/** HTTP helper that captures response headers too (for the x-user JWT). */
function httpReq(url, { method = 'GET', body, headers = {}, timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : require('http');
    const req = mod.request(u, {
      method,
      timeout,
      headers: Object.assign({ 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/json' }, headers),
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

/** Get lyrics for a track. */
async function getLyrics(artist, title) {
  const d = await httpJson(`${API_BASE}/api/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`);
  return d;
}

/** Search music (trending/suggestions). */
async function searchMusic(query) {
  const d = await httpJson(`${API_BASE}/api/music/search?q=${encodeURIComponent(query)}`);
  return d;
}

/** Generic: hit any /api/... path on the broken API (for "use some more apis"). */
async function generic(pathname, params = {}) {
  const qs = Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const d = await httpJson(`${API_BASE}${pathname}${qs ? '?' + qs : ''}`);
  return d;
}

module.exports = { searchSong, getLyrics, searchMusic, generic };
