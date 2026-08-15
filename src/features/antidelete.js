// features/antidelete.js — recovers and reposts "deleted for everyone" messages.
// Only caches messages while `antidelete` is enabled for that chat (toggled through
// group_set_moderation / "turn on antidelete"), so chats that don't want this don't pay the
// cost of downloading and holding onto media they never asked to be cached.
//
// How WhatsApp delete-for-everyone actually arrives: the sender's client posts a new message
// whose content is a `protocolMessage` carrying a `key` that points at the original message's
// id. We treat ANY incoming protocolMessage with a `key.id` as a deletion event (this is the
// standard heuristic — other protocolMessage subtypes like app-state-sync notifications don't
// carry a `key`).
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const moderation = require('./moderation');
const { numFromJid } = require('../utils/helpers');
const logger = require('../logger');

const MAX_ENTRIES = 800;
const TTL_MS = 2 * 60 * 60 * 1000; // 2 hours — no point recovering something from last week

// Map preserves insertion order, which we rely on for cheap oldest-first eviction.
const cache = new Map(); // `${chatId}:${msgId}` -> { senderJid, chatId, ts, kind, text, buffer, mimetype }

function keyFor(chatId, msgId) {
  return `${chatId}:${msgId}`;
}

function evictOld() {
  const cutoff = Date.now() - TTL_MS;
  for (const [k, v] of cache) {
    if (v.ts < cutoff) cache.delete(k);
    else break; // oldest-first order — once we hit a fresh one, the rest are fresher still
  }
  while (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
}

/** Call for every incoming message. Cheap no-op unless antidelete is enabled for this chat. */
async function captureMessage(sock, msg) {
  try {
    const chatId = msg.key.remoteJid;
    if (!chatId || msg.key.fromMe) return;
    const mtype = msg.message;
    if (!mtype || mtype.protocolMessage) return; // deletion events are handled by handleRevoke
    const id = msg.key.id;
    if (!id) return;

    const settings = moderation.getSettings(chatId);
    if (!settings.antidelete) return;

    const senderJid = chatId.endsWith('@g.us') ? msg.key.participant : chatId;
    if (!senderJid) return;

    const entry = { senderJid, chatId, ts: Date.now() };
    const dlOpts = { logger, reuploadRequest: sock.updateMediaMessage };

    if (mtype.conversation || mtype.extendedTextMessage) {
      entry.kind = 'text';
      entry.text = mtype.conversation || mtype.extendedTextMessage.text || '';
    } else if (mtype.imageMessage) {
      entry.kind = 'image';
      entry.text = mtype.imageMessage.caption || '';
      entry.mimetype = mtype.imageMessage.mimetype;
      entry.buffer = await downloadMediaMessage(msg, 'buffer', {}, dlOpts).catch(() => null);
    } else if (mtype.videoMessage) {
      entry.kind = 'video';
      entry.text = mtype.videoMessage.caption || '';
      entry.mimetype = mtype.videoMessage.mimetype;
      entry.buffer = await downloadMediaMessage(msg, 'buffer', {}, dlOpts).catch(() => null);
    } else if (mtype.stickerMessage) {
      entry.kind = 'sticker';
      entry.buffer = await downloadMediaMessage(msg, 'buffer', {}, dlOpts).catch(() => null);
    } else if (mtype.audioMessage) {
      entry.kind = 'audio';
      entry.mimetype = mtype.audioMessage.mimetype;
      entry.buffer = await downloadMediaMessage(msg, 'buffer', {}, dlOpts).catch(() => null);
    } else {
      return; // unsupported message type — nothing useful to cache
    }

    cache.set(keyFor(chatId, id), entry);
    evictOld();
  } catch (e) {
    logger.warn({ err: e.message }, 'antidelete: failed to capture message');
  }
}

/** Call when a protocolMessage carrying a `key` (i.e. a deletion event) arrives. */
async function handleRevoke(sock, msg) {
  try {
    const chatId = msg.key.remoteJid;
    const proto = msg.message?.protocolMessage;
    const deletedId = proto?.key?.id;
    if (!chatId || !deletedId) return;

    const settings = moderation.getSettings(chatId);
    if (!settings.antidelete) return;

    const entry = cache.get(keyFor(chatId, deletedId));
    if (!entry) return; // nothing cached for this id (cached before antidelete was on, or expired)

    const who = `@${numFromJid(entry.senderJid)}`;
    const header = `🗑️ *Anti-delete* — ${who} deleted a message:`;

    if (entry.kind === 'text') {
      await sock.sendMessage(chatId, { text: `${header}\n\n${entry.text || '(empty message)'}`, mentions: [entry.senderJid] });
    } else if (entry.buffer && entry.kind === 'image') {
      await sock.sendMessage(chatId, { image: entry.buffer, caption: `${header}${entry.text ? `\n\n${entry.text}` : ''}`, mentions: [entry.senderJid] });
    } else if (entry.buffer && entry.kind === 'video') {
      await sock.sendMessage(chatId, { video: entry.buffer, caption: `${header}${entry.text ? `\n\n${entry.text}` : ''}`, mentions: [entry.senderJid] });
    } else if (entry.buffer && entry.kind === 'sticker') {
      await sock.sendMessage(chatId, { text: header, mentions: [entry.senderJid] });
      await sock.sendMessage(chatId, { sticker: entry.buffer });
    } else if (entry.buffer && entry.kind === 'audio') {
      await sock.sendMessage(chatId, { text: header, mentions: [entry.senderJid] });
      await sock.sendMessage(chatId, { audio: entry.buffer, mimetype: entry.mimetype || 'audio/ogg; codecs=opus', ptt: true });
    } else {
      await sock.sendMessage(chatId, { text: `${header}\n\n(media could not be recovered)`, mentions: [entry.senderJid] });
    }

    cache.delete(keyFor(chatId, deletedId));
  } catch (e) {
    logger.warn({ err: e.message }, 'antidelete: failed to handle revoke');
  }
}

module.exports = { captureMessage, handleRevoke };
