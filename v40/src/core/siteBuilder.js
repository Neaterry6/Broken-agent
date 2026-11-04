// core/siteBuilder.js — turns fenced code blocks from the AI into a neatly structured,
// downloadable zip (websites, tools, or any multi-file project). Nested paths like
// ```css/style.css``` or ```src/index.js``` are preserved as real folders in the zip.
const fs = require('fs');
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');

function langToFile(lang) {
  const l = (lang || '').toLowerCase();
  if (l === 'html' || l === 'html5' || l === '') return 'index.html';
  if (l === 'css') return 'css/style.css';
  if (l === 'js' || l === 'javascript' || l === 'node') return 'js/script.js';
  if (l === 'json') return 'data.json';
  if (l === 'py' || l === 'python') return 'main.py';
  if (l === 'md' || l === 'markdown') return 'README.md';
  return 'README.txt';
}

/** Strip ../ traversal and leading slashes so nothing can escape the output dir. */
function sanitizePath(p) {
  return p
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
}

/**
 * Parses ```path/to/file.ext ...``` (named, preferred — preserves folder structure)
 * or ```lang ...``` (language-only fences, mapped to a sensible default path).
 */
function parseFiles(answer) {
  const files = [];
  const seen = new Set();
  const named = /```\s*([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)\s*\n([\s\S]*?)```/g;
  let m;
  while ((m = named.exec(answer)) !== null) {
    const name = sanitizePath(m[1].trim());
    if (!name || seen.has(name)) continue;
    seen.add(name);
    files.push({ name, code: m[2].trim() });
  }
  if (!files.length) {
    const classic = /```([a-zA-Z0-9+#-]*)\s*\n?([\s\S]*?)```/g;
    while ((m = classic.exec(answer)) !== null) {
      const name = langToFile(m[1]);
      if (seen.has(name)) continue;
      seen.add(name);
      files.push({ name, code: m[2].trim() });
    }
  }
  return files;
}

function buildZip(files, outDir, { requireIndexHtml = true, zipName = 'project' } = {}) {
  const zip = new AdmZip();
  for (const f of files) {
    if (f.code) zip.addFile(f.name, Buffer.from(f.code, 'utf8'));
  }
  if (requireIndexHtml && !files.some((f) => f.name === 'index.html')) {
    zip.addFile('index.html', Buffer.from('<h1>Generated site</h1>', 'utf8'));
  }
  const outPath = path.join(outDir || os.tmpdir(), `${zipName}-${Date.now()}.zip`);
  zip.writeZip(outPath);
  return outPath;
}

module.exports = { parseFiles, buildZip, sanitizePath };
