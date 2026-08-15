// features/fixer.js — "fix my zip" capability.
// Receives a zip buffer + the user's complaint, then:
//   1. Unzips into memory (via adm-zip, no shell needed)
//   2. Reads the code files
//   3. Sends them + the complaint to the AI (reasoning) to get fixed versions
//   4. Rewrites changed files, re-zips, and returns the fixed zip path.
const AdmZip = require('adm-zip');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'broken-fixer-'));

// Extensions we consider "code" and feed to the model for fixing.
const CODE_EXT = new Set(['js', 'jsx', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'html', 'css', 'json', 'yml', 'yaml', 'sh', 'md', 'txt', 'xml', 'sql']);

function isCode(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return CODE_EXT.has(ext);
}

/** Read a zip buffer into a map of { path -> { content, isCode, size } }. */
function readZip(buffer) {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries().filter((e) => !e.isDirectory);
  const files = {};
  for (const e of entries) {
    const name = e.entryName;
    // skip node_modules / hidden junk / binary blobs that aren't code
    if (name.includes('node_modules/') || name.includes('/node_modules/')) continue;
    const isBinary = /\.(png|jpe?g|gif|webp|ico|mp3|mp4|zip|gz|woff2?|ttf|eot|pdf|exe|so|dll|jar)$/i.test(name);
    if (isBinary) continue;
    files[name] = {
      name,
      isCode: isCode(name),
      content: e.getData().toString('utf8'),
      size: e.header.size,
    };
  }
  return files;
}

/**
 * Ask the AI to produce fixed content for the given files based on the complaint.
 * Returns a map of { path -> fixedContent } for files the AI changed.
 */
async function fixWithAI(aiClient, files, complaint, codeFiles) {
  // Build a compact context of the code files (truncate very large ones).
  const codeCtx = codeFiles
    .map((f) => `===== FILE: ${f.name} =====\n${f.content.slice(0, 4000)}`)
    .join('\n\n');

  const prompt = `A user sent a zip project and reported this problem:

PROBLEM: ${complaint}

Here are the project's code files:
${codeCtx}

Your job: find the bug(s) related to the problem and fix them. Output the COMPLETE corrected
content of each file that needs a fix, formatted EXACTLY like this (one block per file):

\`\`\`fix:path/to/file.js
<full corrected file content>
\`\`\`

Only include files you actually changed. Do not explain — just the fixed file blocks. If nothing
needs fixing, output exactly: NO_FIX_NEEDED`;

  const answer = await aiClient.simpleComplete(prompt, 'You are an expert software debugger. Fix code precisely, keep the rest unchanged.');
  if (/NO_FIX_NEEDED/i.test(answer)) return {};

  const changed = {};
  const re = /```fix:([^\n]+)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(answer)) !== null) {
    const p = m[1].trim().replace(/^\.\//, '');
    changed[p] = m[2].trim();
  }
  return changed;
}

/**
 * Main entry. Returns { ok, zipPath?, changed: [], message }.
 * @param {Buffer} buffer - the incoming zip
 * @param {string} complaint - what the user says is wrong
 * @param {object} aiClient - the AIClient (for reasoning)
 */
async function fixZip(buffer, complaint, aiClient) {
  let files;
  try {
    files = readZip(buffer);
  } catch (e) {
    return { ok: false, error: `Could not read that zip: ${e.message}` };
  }
  const names = Object.keys(files);
  if (!names.length) return { ok: false, error: 'That zip has no readable files.' };

  const codeFiles = names.map((n) => files[n]).filter((f) => f.isCode);
  if (!codeFiles.length) return { ok: false, error: 'No code files found to fix.' };

  let changed;
  try {
    changed = await fixWithAI(aiClient, files, complaint, codeFiles);
  } catch (e) {
    return { ok: false, error: `AI fix failed: ${e.message}` };
  }

  if (!Object.keys(changed).length) {
    return { ok: true, noChanges: true, message: "I looked through the project and didn't find anything to fix for that. Can you describe the problem more specifically?" };
  }

  // Build the fixed zip.
  const zip = new AdmZip();
  for (const n of names) {
    const content = changed[n] !== undefined ? changed[n] : files[n].content;
    zip.addFile(n, Buffer.from(content, 'utf8'));
  }
  const out = path.join(TMP, `fixed_${Date.now()}.zip`);
  zip.writeZip(out);
  return { ok: true, zipPath: out, changed: Object.keys(changed), files: codeFiles.map((f) => f.name) };
}

module.exports = { fixZip, readZip, isCode };
