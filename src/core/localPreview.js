// core/localPreview.js — serves a just-built website (from build_website's file list) over an
// ephemeral local static HTTP server, screenshots it with a headless browser, then tears the
// server down. Intentionally does NOT execute any generated code (no npm install, no running
// server-side scripts) — it only serves static files that were already written to disk and
// takes a picture. That keeps this to "show me what it looks like", not "run arbitrary code".
const http = require('http');
const path = require('path');

const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

/** files: [{ name, code }] as produced by siteBuilder.parseFiles. Static-only, in-memory. */
function startStaticServer(files) {
  const byPath = new Map(files.map((f) => [`/${f.name}`.replace(/\/+/g, '/'), f.code]));
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/index.html';
    const body = byPath.get(p);
    if (body == null) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(p);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'text/plain' });
    res.end(body);
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

/**
 * Renders `page` (default index.html) from `files` and returns a PNG screenshot buffer.
 * Requires puppeteer (`npm i puppeteer`) — not bundled by default because it's a heavy
 * download; this throws a clear error if it isn't installed rather than failing silently.
 */
async function screenshotBuild(files, { page = 'index.html', width = 1280, height = 800 } = {}) {
  let puppeteer;
  try {
    puppeteer = require('puppeteer');
  } catch {
    throw new Error("puppeteer isn't installed — run `npm i puppeteer` to enable local previews.");
  }
  const server = await startStaticServer(files);
  const port = server.address().port;
  let browser;
  try {
    browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const tab = await browser.newPage();
    await tab.setViewport({ width, height });
    await tab.goto(`http://127.0.0.1:${port}/${page.replace(/^\//, '')}`, { waitUntil: 'networkidle0', timeout: 15000 });
    const buf = await tab.screenshot({ type: 'png' });
    return buf;
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
}

module.exports = { screenshotBuild };
