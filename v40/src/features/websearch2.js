// features/websearch2.js — reliable web search + link content fetching.
// Uses dependable JSON APIs (DuckDuckGo instant answer + Wikipedia) instead of
// fragile HTML scraping (search engines bot-block server requests). Ranks results
// by relevance signal. Also fetches + extracts readable text from any URL.
const https = require('https');
const { URL } = require('url');

function httpGet(url, timeout = 15000) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : require('http');
    const req = mod.request(u, {
      method: 'GET',
      timeout,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Accept-Language': 'en' },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', () => resolve({ status: 0, body: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
    req.end();
  });
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

/** DuckDuckGo instant-answer API — clean JSON, reliable. */
async function ddgInstant(query) {
  const r = await httpGet(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`);
  const results = [];
  try {
    const d = JSON.parse(r.body);
    if (d.AbstractText) results.push({ title: d.Heading || query, url: d.AbstractURL || '', snippet: d.AbstractText });
    for (const t of d.RelatedTopics || []) {
      if (t.Text) results.push({ title: t.Text.slice(0, 90), url: t.FirstURL || '', snippet: t.Text });
      if (results.length >= 5) break;
    }
  } catch {}
  return results;
}

/** Wikipedia search API — clean JSON, great for facts/definitions. */
async function wikiSearch(query) {
  // add a small delay-independent retry: try api.php, fall back to REST summary
  const r = await httpGet(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=4`);
  const results = [];
  try {
    const d = JSON.parse(r.body);
    for (const s of (d.query && d.query.search) || []) {
      results.push({
        title: s.title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, '_'))}`,
        snippet: decodeEntities(s.snippet.replace(/<[^>]+>/g, '')),
      });
    }
  } catch {}
  if (!results.length) {
    // REST summary fallback (different endpoint, sometimes not rate-limited)
    const s = await httpGet(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(query.replace(/ /g, '_'))}`);
    try {
      const d = JSON.parse(s.body);
      if (d.title && d.extract) results.push({ title: d.title, url: d.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(d.title.replace(/ /g, '_'))}`, snippet: d.extract });
    } catch {}
  }
  return results;
}

/** Simple relevance score — count query terms in title/snippet/url. */
function score(result, terms) {
  const hay = (result.title + ' ' + result.snippet + ' ' + result.url).toLowerCase();
  let s = 0;
  for (const t of terms) if (hay.includes(t)) s++;
  return s;
}

/** Search multiple sources, dedupe by URL, rank by relevance, return top N. */
async function searchBest(query, limit = 5) {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 2);
  const engines = [ddgInstant, wikiSearch];
  const seen = new Set();
  const all = [];
  for (const engine of engines) {
    try {
      const res = await engine(query);
      for (const r of res) {
        if (!r.url || seen.has(r.url)) continue;
        seen.add(r.url);
        all.push({ ...r, score: score(r, terms) });
      }
    } catch {}
  }
  all.sort((a, b) => b.score - a.score);
  return all.slice(0, limit);
}

/** Fetch a URL and extract readable text content. */
async function fetchContent(url) {
  const r = await httpGet(url);
  if (!r.body) return { ok: false, error: 'Could not fetch (blocked or unreachable).' };
  if (/json/i.test(r.headers['content-type'] || '')) {
    return { ok: true, type: 'json', content: r.body.slice(0, 4000) };
  }
  const text = r.body
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return { ok: true, type: 'html', content: decodeEntities(text).slice(0, 4000) };
}

module.exports = { searchBest, fetchContent };
