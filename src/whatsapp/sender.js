// whatsapp/sender.js — helpers for sending text/files, with chunking for long text.
const fs = require('fs');
const logger = require('../logger');
const { chunkText } = require('../utils/helpers');

function makeSender(sock) {
  // Sanitize outgoing text: collapse runs of blank lines to one, and strip
  // asterisks/slashes that render as ugly artifacts in WhatsApp.
  function sanitize(text) {
    let s = String(text || '');
    // collapse 2+ blank lines (with optional whitespace) to a single newline
    s = s.replace(/\n[ \t]*\n[ \t]*\n+/g, '\n\n');
    // remove stray asterisks (markdown bold) and slashes unless they're part of a URL/path
    s = s.replace(/\*/g, '');
    // protect URLs, then strip remaining stray slashes, then restore URLs
    const urls = [];
    s = s.replace(/https?:\/\/[^\s]+/g, (m) => { urls.push(m); return `\u0000${urls.length - 1}\u0000`; });
    s = s.replace(/\/{2,}/g, ' ').replace(/(?<!\w)\/(?!\w)/g, '');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => urls[Number(i)]);
    return s.trim();
  }

  async function sendText(jid, text, opts = {}) {
    const parts = chunkText(sanitize(text), 4000);
    let lastMsg = null;
    for (const part of parts) {
      try {
        lastMsg = await sock.sendMessage(jid, { text: part }, opts);
      } catch (e) {
        logger.warn({ err: e.message }, 'send text failed');
      }
    }
    return lastMsg; // Return last message key for tracking
  }

  /** Returns { ok, error }. Kept as a rich object (not just a boolean) so callers — like the
   *  build_website/build_project tools — can tell the model and the user *why* a send failed
   *  instead of just going quiet. */
  async function sendFile(jid, filePath, fileName, caption) {
    try {
      const data = fs.readFileSync(filePath);
      if (!data.length) throw new Error('generated zip was empty (0 bytes)');
      await sock.sendMessage(jid, { document: data, mimetype: 'application/zip', fileName, caption: caption || '' });
      return { ok: true };
    } catch (e) {
      logger.warn({ err: e.message, filePath, fileName }, 'send file failed');
      return { ok: false, error: e.message };
    }
  }

  async function sendSticker(jid, buffer) {
    try {
      await sock.sendMessage(jid, { sticker: buffer });
      return true;
    } catch (e) {
      logger.warn({ err: e.message }, 'send sticker failed');
      return false;
    }
  }

  /** source: a Buffer, or a remote https URL string (e.g. from an AI image-gen result). */
  async function sendImage(jid, source, caption) {
    try {
      const image = Buffer.isBuffer(source) ? source : { url: source };
      await sock.sendMessage(jid, { image, caption: caption || '' });
      return true;
    } catch (e) {
      logger.warn({ err: e.message }, 'send image failed');
      return false;
    }
  }

  /** source: a Buffer, or a remote https URL string (e.g. from an AI video-gen result). */
  async function sendVideo(jid, source, caption) {
    try {
      const video = Buffer.isBuffer(source) ? source : { url: source };
      await sock.sendMessage(jid, { video, caption: caption || '' });
      return true;
    } catch (e) {
      logger.warn({ err: e.message }, 'send video failed');
      return false;
    }
  }

  async function typing(jid, on = true) {
    try {
      await sock.sendPresenceUpdate(on ? 'composing' : 'paused', jid);
    } catch {}
  }

  async function deleteMessage(jid, key) {
    try {
      await sock.sendMessage(jid, { delete: key });
    } catch (e) {
      logger.warn({ err: e.message }, 'delete message failed');
    }
  }

  return { sendText, sendFile, sendSticker, sendImage, sendVideo, typing, deleteMessage };
}

module.exports = { makeSender };
