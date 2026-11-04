// utils/helpers.js — small pure helpers used across the codebase.

const LINK_RE = /(https?:\/\/|www\.|wa\.me\/|chat\.whatsapp\.com\/)[^\s]+/i;

function numFromJid(jid) {
  return String(jid || '').split('@')[0].split(':')[0];
}

function isGroupJid(jid) {
  return String(jid || '').endsWith('@g.us');
}

function containsLink(text) {
  return LINK_RE.test(String(text || ''));
}

function containsGroupInviteLink(text) {
  return /chat\.whatsapp\.com\/[A-Za-z0-9]+/i.test(String(text || ''));
}

/**
 * Detects the special message WhatsApp posts into a group when someone mentions/tags that
 * group in their own Status update. The known Baileys/WAProto field name is
 * `groupStatusMentionMessage`, but proto field names have shifted across Baileys versions in
 * the past, so we also fall back to scanning for any key that looks like it (case-insensitive
 * "statusmention"). Safe either way — worst case this never matches and antigroupmention is a
 * no-op, rather than throwing.
 */
function isGroupStatusMentionMessage(mt) {
  if (!mt || typeof mt !== 'object') return false;
  if (mt.groupStatusMentionMessage) return true;
  return Object.keys(mt).some((k) => /statusmention/i.test(k));
}

/** Extract ```filename ...``` or ```lang ...``` fenced blocks from AI output. */
function extractCodeBlocks(answer) {
  const out = [];
  const re = /```([a-zA-Z0-9+#./_-]*)\n?([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(answer || '')) !== null) {
    out.push({ language: m[1] || 'text', code: m[2].trim() });
  }
  return out;
}

function fmtCurrency(amount, name) {
  return `${Number(amount).toLocaleString('en-US')} ${name}`;
}

function chunkText(text, size = 4000) {
  const chunks = [];
  let s = String(text || '');
  while (s.length > size) {
    chunks.push(s.slice(0, size));
    s = s.slice(size);
  }
  if (s.length) chunks.push(s);
  return chunks.length ? chunks : [''];
}

function timeAgo(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

module.exports = {
  numFromJid,
  isGroupJid,
  containsLink,
  containsGroupInviteLink,
  isGroupStatusMentionMessage,
  extractCodeBlocks,
  fmtCurrency,
  chunkText,
  timeAgo,
};
