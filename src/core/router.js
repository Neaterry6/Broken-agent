// core/router.js — the main per-message pipeline:
//   1. deterministic moderation checks (instant, no AI involved)
//   2. quick built-in shortcuts (help, ping) — no prefix needed
//   3. fall through to the AI agent (which has tools for economy/group-admin/etc)
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const perms = require('../utils/permissions');
const moderation = require('../features/moderation');
const economy = require('../features/economy');
const stickers = require('../features/stickers');
const afk = require('../features/afk');
const autoreply = require('../features/autoreply');
const daemons = require('../features/daemons');
const deletehandler = require('../features/deletehandler');
const gamehost = require('../features/gamehost');
const leveling = require('../features/leveling');
const customCommands = require('../features/customCommands');
const obsidian = require('../features/obsidian');
const names = require('../features/names');
const fixer = require('../features/fixer');
const tts = require('../features/tts');
const omegatech = require('../features/omegatech');
const { Collection } = require('../db');
const { numFromJid, isGroupJid, fmtCurrency, isGroupStatusMentionMessage, timeAgo } = require('../utils/helpers');
const memory = require('./memory');
const { buildSystemPrompt } = require('../ai/persona');
const logger = require('../logger');

// anti-spam tracker (module-level so it persists across messages)
/** Human-like pacing: read time + a rough "typing speed" delay, capped so it never feels laggy. */
function humanDelayMs(text) {
  const len = String(text || '').length;
  const readMs = 400 + Math.min(len * 8, 2500); // skim/compose time, caps ~2.9s
  const jitter = Math.floor(Math.random() * 500);
  return Math.min(readMs + jitter, 3800);
}

const spam = new Map();
// group metadata cache (60s TTL) — avoids a network fetch on every message
const groupMetaCache = new Map();
// sticker-reply cooldown: only auto-reply to stickers once per chat every 3 hours
const stickerCooldown = new Map();
const STICKER_COOLDOWN_MS = 3 * 60 * 60 * 1000;
async function cachedGroupMeta(sock, jid) {
  const hit = groupMetaCache.get(jid);
  if (hit && Date.now() - hit.t < 60000) return hit.meta;
  try {
    const meta = await sock.groupMetadata(jid);
    groupMetaCache.set(jid, { meta, t: Date.now() });
    if (groupMetaCache.size > 200) groupMetaCache.clear();
    return meta;
  } catch (e) {
    logger.warn({ err: e.message }, 'failed to fetch group metadata');
    return hit ? hit.meta : null;
  }
}

const HELP_TEXT = `╭──────〔 GENERAL COMMANDS 〕──────╮
│ ✦ help - this menu
│ ✦ ping
│ ✦ play <song> - send audio
│ ✦ lyrics <title> - get song lyrics
│ ✦ .nano <prompt> - AI image
│ ✦ .nanopro - blend images
│ ✦ .blackbox <ask> - AI agent
│ ✦ .rch <link> <emoji> - react channel
│ ✦ weather <city>
│ ✦ translate
│ ✦ calc <expression>
│ ✦ uptime / botinfo / contact
╰────────────────────────────╯

╭──────〔 AI & MEDIA 〕──────╮
│ ✦ generate image of...
│ ✦ make a video of...
│ ✦ build me a website for...
│ ✦ push to github
│ ✦ send me a photo (vision)
╰────────────────────────────╯

╭──────〔 GROUP COMMANDS 〕──────╮
│ ✦ /tagall
│ ✦ /kick
│ ✦ /promote
│ ✦ /demote
│ ✦ /gclock
│ ✦ /gcunlock
│ ✦ /antilink
│ ✦ /antigroupmention
╰────────────────────────────╯

Use /help to return to the main menu.`;

function makeRouter({ sock, aiClient, senderName }) {
  const { sendText, sendFile, sendSticker, sendImage, sendVideo, typing, deleteMessage } = require('../whatsapp/sender').makeSender(sock);

  // Help menu: send a banner image first, then the box-formatted help text.
  const HELP_BANNER = 'https://broken-api-production-31d5.up.railway.app/help-banner.jpg';
  async function sendHelpWithBanner(jid) {
    try { await sendImage(jid, HELP_BANNER, ''); } catch (e) { /* banner is optional */ }
    return sendText(jid, HELP_TEXT);
  }

  const BROKEN = 'https://broken-api-production-31d5.up.railway.app';

  // play <song> — search YouTube, fetch a real audio stream via BROKEN API, send the mp3.
  async function handlePlay(jid, query, msg) {
    const axios = require('axios');
    const q = String(query || '').trim();
    if (!q) return sendText(jid, '🎵 *Usage:* `play <song name>`');
    try {
      await sendText(jid, `🔍 Searching *${q}*...`);
      const search = await axios.get(`${BROKEN}/api/yt/search`, { params: { q }, timeout: 30000 });
      const results = search.data && search.data.results;
      if (!results || !results.length) return sendText(jid, `❌ Couldn't find *${q}*.`);
      const hit = results[0];
      const title = hit.title || q;
      const videoUrl = hit.url || hit.shortUrl || (hit.id ? `https://www.youtube.com/watch?v=${hit.id}` : null);
      const thumb = hit.thumbnail || '';
      if (!videoUrl) return sendText(jid, `❌ Couldn't resolve *${title}*.`);
      const dl = await axios.get(`${BROKEN}/api/downloader/all`, { params: { url: videoUrl }, timeout: 60000 });
      const d = dl.data;
      if (!d || !d.streamUrl) return sendText(jid, `❌ Couldn't grab the audio for *${title}*.`);
      return sendStream(jid, d.streamUrl, title || d.title, thumb || d.thumbnail, d.duration);
    } catch (e) {
      return sendText(jid, `❌ Play failed: ${(e.response && e.response.data && e.response.data.error) || e.message}`);
    }
  }

  async function sendStream(jid, url, title, thumb, duration) {
    const axios = require('axios');
    try {
      await sendText(jid, `⬇️ Downloading *${title}*${duration ? ' (' + duration + ')' : ''}...`);
      const buf = await axios.get(url, { responseType: 'arraybuffer', timeout: 120000 });
      const media = Buffer.from(buf.data);
      await sock.sendMessage(jid, {
        audio: media,
        mimetype: 'audio/mpeg',
        fileName: `${(title || 'audio').replace(/[\\/:*?"<>|]/g, '').slice(0, 60)}.mp3`,
      });
      await sendText(jid, `🎧 *${title}*`);
      return true;
    } catch (e) {
      return sendText(jid, `❌ Audio download failed: ${e.message}`);
    }
  }

  // lyrics <title> [artist] — fetch lyrics via BROKEN API and send them.
  async function handleLyrics(jid, query, msg) {
    const axios = require('axios');
    const q = String(query || '').trim();
    if (!q) return sendText(jid, '🎤 *Usage:* `lyrics <song title> [artist]`');
    try {
      const parts = q.split(/[-,]| by /i).map((s) => s.trim()).filter(Boolean);
      const title = parts[0] || q;
      const artist = parts[1] || '';
      const search = await axios.get(`${BROKEN}/api/lyrics/search`, { params: { q: title }, timeout: 30000 });
      const results = search.data && search.data.results;
      if (!results || !results.length) return sendText(jid, `❌ No results for *${title}*.`);
      const hit = results[0];
      const lyric = await axios.get(`${BROKEN}/api/lyrics`, {
        params: { artist: hit.artist || artist, title: hit.title || title },
        timeout: 30000,
      });
      const text = lyric.data && (lyric.data.lyrics || lyric.data.text || lyric.data.result);
      const artistName = hit.artist || artist;
      if (!text) return sendText(jid, `🎤 *${hit.title}*${artistName ? ' — ' + artistName : ''}\n\n(Lyrics not available.)`);
      return sendText(jid, `🎤 *${hit.title}*${artistName ? ' — ' + artistName : ''}\n\n${String(text).slice(0, 3500)}`);
    } catch (e) {
      return sendText(jid, `❌ Lyrics failed: ${(e.response && e.response.data && e.response.data.error) || e.message}`);
    }
  }

  async function handleIncoming(msg) {
    const jid = msg.key.remoteJid;
    if (!jid || msg.key.fromMe) return;
    process._msgCount = (process._msgCount || 0) + 1;
    
    // Check daemon mode
    if (!daemons.isDaemonActive()) {
      logger.debug('Daemon mode disabled, ignoring message');
      return;
    }
    
    const isGroup = isGroupJid(jid);
    const senderJid = isGroup ? msg.key.participant : jid;
    if (!senderJid) return;

    // Remember the sender's WhatsApp display name so we can address them by name/number
    // instead of raw jid/lid later (the number-only fallback resolves once group metadata
    // — needed to unmask @lid ids — is fetched further down).
    if (msg.pushName) names.rememberPush(senderJid, msg.pushName);
    
    // Check group mode
    if (isGroup && !daemons.isGroupModeActive()) {
      logger.debug('Group mode disabled, ignoring group message');
      return;
    }

    // Private mode / curfew: block non-owners in DMs.
    if (!isGroup && obsidian.dmBlocked(senderJid)) {
      return;
    }
    
    const mt = msg.message;
    if (!mt) return;
    
    // --- leveling: award XP for any real incoming message (rate-limited internally) ---
    const levelResult = leveling.onMessage(numFromJid(senderJid));
    if (levelResult.leveledUp) {
      const label = names.displayLabel(senderJid, isGroup ? jid : null);
      const achLine = levelResult.achievement ? `\n🏆 Achievement unlocked: ${levelResult.achievement.emoji} *${levelResult.achievement.name}*` : '';
      sendText(jid, `🎉 @${label} leveled up to *Level ${levelResult.newLevel}*!${achLine}`, isGroup ? { mentions: [senderJid] } : {}).catch(() => {});
    }

    // Track bot's sent messages for auto-reply
    if (msg.key.fromMe) {
      autoreply.addBotMessage(msg.key);
    }

    // --- stickers: save on receipt, reply with a random one — handled before any text logic ---
    if (mt.stickerMessage) {
      try {
        const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
        stickers.saveSticker(buffer, { chatId: jid, senderId: numFromJid(senderJid) });
        // Anti-spam: only auto-reply to a sticker in this chat once every 3 hours.
        const last = stickerCooldown.get(jid) || 0;
        if (Date.now() - last >= STICKER_COOLDOWN_MS) {
          stickerCooldown.set(jid, Date.now());
          // most of the time reply with a sticker; occasionally with a short text line
          if (Math.random() < config.stickers.replyToStickerChance) {
            const back = stickers.getRandom();
            if (back) await sendSticker(jid, back);
          } else {
            const reply = ['Nice sticker! 😄', 'Haha 😂', 'That one\'s a classic 😎', '👌🔥', 'Love it!'];
            await sendText(jid, reply[Math.floor(Math.random() * reply.length)]);
          }
        }
      } catch (e) {
        logger.warn({ err: e.message }, 'failed to handle incoming sticker');
      }
      return;
    }

    // A "group status mention" is the special message WhatsApp posts into a group when
    // someone mentions/tags that group in their own Status update — not a normal text message.
    const isGroupStatusMention = isGroupStatusMentionMessage(mt);
    const hasImage = !!mt.imageMessage;
    const hasMedia = hasImage || !!mt.videoMessage || !!mt.audioMessage;

    const rawText = (mt.conversation || mt.extendedTextMessage?.text || mt.imageMessage?.caption || mt.videoMessage?.caption || '').trim();
    if (!rawText && !isGroupStatusMention && !hasMedia) return;

    // contextInfo is used by the viewonce reveal (below) AND the zip-fix section later
    const ctxInfoDoc = mt.extendedTextMessage?.contextInfo;

    // --- view-once reveal: reply to a view-once image/video with "open"/"viewonce" to re-send it ---
    const voQuoted = ctxInfoDoc?.quotedMessage?.viewOnceMessageV2 || ctxInfoDoc?.quotedMessage?.viewOnceMessage;
    if (voQuoted && /^(open|viewonce|view once|reveal|send)\b/i.test(rawText)) {
      try {
        const inner = voQuoted.message || voQuoted.viewOnceMessageV2Extension || {};
        const voMsg = {
          key: { remoteJid: jid, id: ctxInfoDoc.stanzaId, participant: ctxInfoDoc.participant, fromMe: false },
          message: ctxInfoDoc.quotedMessage.viewOnceMessageV2 || ctxInfoDoc.quotedMessage.viewOnceMessage,
        };
        const voInner = ctxInfoDoc.quotedMessage.viewOnceMessageV2?.message || ctxInfoDoc.quotedMessage.viewOnceMessage?.message || {};
        if (voInner.imageMessage || voInner.videoMessage) {
          const buf = await downloadMediaMessage({ ...voMsg, message: voInner }, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
          if (voInner.imageMessage) await sock.sendMessage(jid, { image: buf });
          else if (voInner.videoMessage) await sock.sendMessage(jid, { video: buf, mimetype: voInner.videoMessage.mimetype });
          return;
        }
      } catch (e) {
        logger.warn({ err: e.message }, 'viewonce reveal failed');
        return sendText(jid, `❌ Couldn't reveal that view-once media: ${e.message}`);
      }
    }
    
    // --- Handle delete command ---
    if (rawText && deletehandler.isDeleteCommand(rawText)) {
      const result = await deletehandler.handleDelete(sock, msg, deleteMessage);
      if (result.success) {
        await sendText(jid, result.message);
      } else {
        await sendText(jid, result.message);
      }
      return;
    }

    // --- Fix-my-zip: user replies to a .zip with a complaint ("fix this", "it errors") ---
    const quotedDoc = ctxInfoDoc?.quotedMessage?.documentMessage;
    if (quotedDoc && /\.zip$/i.test(quotedDoc.fileName || '')) {
      const wantsFix = /(fix|error|broken|not working|bug|crash|issue|problem|repair|debug|correct)/i.test(rawText);
      if (wantsFix) {
        await typing(jid, true);
        await sendText(jid, '🔧 Let me look at that zip...');
        try {
          const quotedMsg = {
            key: { remoteJid: jid, id: ctxInfoDoc.stanzaId, participant: ctxInfoDoc.participant, fromMe: false },
            message: ctxInfoDoc.quotedMessage,
          };
          const buf = await downloadMediaMessage(quotedMsg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
          const complaint = rawText.replace(/^(fix|please fix|it has|the |this |zip )/i, '').trim() || 'the project has an error, find and fix it';
          const res = await fixer.fixZip(buf, complaint, aiClient);
          if (!res.ok) return sendText(jid, `❌ ${res.error}`);
          if (res.noChanges) return sendText(jid, res.message);
          const fixedFile = fs.readFileSync(res.zipPath);
          await sock.sendMessage(jid, { document: fixedFile, mimetype: 'application/zip', fileName: `fixed-${path.basename(res.zipPath)}`, caption: `🔧 Fixed. Changed: ${res.changed.join(', ')}` });
          return;
        } catch (e) {
          logger.warn({ err: e.message }, 'zip fix failed');
          return sendText(jid, `❌ Couldn't process that zip: ${e.message}`);
        }
      }
    }
    
    // --- Handle daemon toggle commands ---
    if (perms.isOwner(senderJid)) {
      if (/^\.broken\s*dmon$/i.test(rawText)) {
        daemons.toggleDaemon(true);
        await sendText(jid, '✅ Daemon mode ON — I will respond to messages.');
        return;
      }
      if (/^\.broken\s*dmoff$/i.test(rawText)) {
        daemons.toggleDaemon(false);
        await sendText(jid, '⏸️ Daemon mode OFF — I will ignore all messages.');
        return;
      }
      if (/^\.broken\s*groupon$/i.test(rawText)) {
        daemons.toggleGroup(true);
        await sendText(jid, '✅ Group mode ON — I will respond in groups.');
        return;
      }
      if (/^\.broken\s*groupoff$/i.test(rawText)) {
        daemons.toggleGroup(false);
        await sendText(jid, '⏸️ Group mode OFF — I will ignore group messages.');
        return;
      }
    }

    const mentions =
      mt.extendedTextMessage?.contextInfo?.mentionedJid ||
      mt.imageMessage?.contextInfo?.mentionedJid ||
      mt.videoMessage?.contextInfo?.mentionedJid ||
      [];
    // WhatsApp multi-device sometimes reports the bot's own identity as its phone-number
    // JID (sock.user.id) and sometimes as its "linked id" (sock.user.lid) — a tag can arrive
    // using either one. Checking against both is what makes "tag the bot" reliably work.
    const selfNums = new Set([sock.user?.id, sock.user?.lid].filter(Boolean).map(numFromJid));

    let groupMeta = null;
    if (isGroup) {
      groupMeta = await cachedGroupMeta(sock, jid);
    }
    // Display label for @-mentions in bot text: name + real number, not raw jid/lid.
    // NOTE: moderation.* calls below use numFromJid(senderJid) as their internal tracking
    // key on purpose — that must stay a stable id, so only the sendText(...) display text
    // is switched to `who`, not the moderation function arguments.
    const who = names.displayLabel(senderJid, isGroup ? jid : null, groupMeta);

    // --- 1. deterministic moderation (runs even if the bot wouldn't otherwise reply) ---
    if (isGroup && groupMeta) {
      const senderIsAdmin = perms.canModerate(senderJid, groupMeta);
      if (!senderIsAdmin) {
        const settings = moderation.getSettings(jid);

        if (isGroupStatusMention && settings.antigroupmention) {
          await deleteMessage(jid, msg.key);
          await sendText(jid, `🚫 Removed a group-status mention from @${who}.`, { mentions: [senderJid] });
          return;
        }

        if (settings.antiflood && moderation.checkFlood(jid, numFromJid(senderJid), settings)) {
          await deleteMessage(jid, msg.key);
          const count = moderation.addWarning(jid, numFromJid(senderJid));
          if (settings.warnBeforeKick && count >= settings.maxWarnings) {
            try {
              await sock.groupParticipantsUpdate(jid, [senderJid], 'remove');
              moderation.clearWarnings(jid, numFromJid(senderJid));
              moderation.clearFlood(jid, numFromJid(senderJid));
              await sendText(jid, `🚫 @${who} was removed for repeated message flooding.`, { mentions: [senderJid] });
            } catch (e) {
              await sendText(jid, `⚠️ @${who} is flooding the chat but I need admin rights to remove them.`, { mentions: [senderJid] });
            }
          } else {
            await sendText(jid, `🚨 @${who} slow down — flood control triggered. Warning ${count}/${settings.maxWarnings}.`, { mentions: [senderJid] });
          }
          return;
        }

        const violation = moderation.checkMessage(jid, rawText, mentions.length);
        if (violation) {
          await deleteMessage(jid, msg.key);

          // antilink can optionally skip the warning system entirely and kick on the spot.
          if (violation === 'external link' && settings.antilinkKick) {
            try {
              await sock.groupParticipantsUpdate(jid, [senderJid], 'remove');
              moderation.clearWarnings(jid, numFromJid(senderJid));
              await sendText(jid, `🔗🚫 @${who} was removed for posting a link.`, { mentions: [senderJid] });
            } catch (e) {
              await sendText(jid, `⚠️ @${who} posted a link but I need admin rights to remove them.`, { mentions: [senderJid] });
            }
            return;
          }

          const count = moderation.addWarning(jid, numFromJid(senderJid));
          if (settings.warnBeforeKick && count >= settings.maxWarnings) {
            try {
              await sock.groupParticipantsUpdate(jid, [senderJid], 'remove');
              moderation.clearWarnings(jid, numFromJid(senderJid));
              await sendText(jid, `🚫 @${who} was removed after repeated ${violation} violations.`, { mentions: [senderJid] });
            } catch (e) {
              await sendText(jid, `⚠️ Tried to remove @${who} but I need admin rights.`, { mentions: [senderJid] });
            }
          } else {
            await sendText(
              jid,
              `🔗 Removed a message from @${who} (${violation}). Warning ${count}/${settings.maxWarnings}.`,
              { mentions: [senderJid] }
            );
          }
          return; // don't also treat this as a chat/agent message
        }
      }
    }

    // --- AFK: runs for every message regardless of whether the bot is being addressed ---
    if (rawText) {
      const settingReason = afk.parseAfkCommand(rawText);
      const prevAfk = afk.getAfk(senderJid);

      if (settingReason !== null) {
        afk.setAfk(senderJid, settingReason);
        await sendText(jid, `💤 You're now AFK: ${settingReason}`);
      } else {
        if (prevAfk) {
          afk.clearAfk(senderJid);
          await sendText(jid, `👋 Welcome back @${who}! Cleared your AFK status.`, { mentions: [senderJid] });
        }
        // anyone @mentioned or replied to who is AFK gets an auto-note
        const repliedTo = mt.extendedTextMessage?.contextInfo?.participant;
        const targets = new Set(mentions.map((m) => numFromJid(m)));
        if (repliedTo) targets.add(numFromJid(repliedTo));
        targets.delete(numFromJid(senderJid));
        for (const t of targets) {
          const info = afk.getAfk(t);
          if (info) {
            await sendText(jid, `💤 @${t} is AFK: ${info.reason} (since ${timeAgo(Date.now() - info.since)} ago)`, { mentions: [t] });
          }
        }
      }
    }

    if (isGroupStatusMention) return; // nothing else to do with this message type
    if (!rawText && !hasMedia) return;

    // --- 2. decide whether the bot should engage this message at all ---
    const lower = rawText.toLowerCase();
    const mentionedMe = mentions.some((j) => selfNums.has(numFromJid(j)));
    const isReplyToBot = mt.extendedTextMessage?.contextInfo?.participant && selfNums.has(numFromJid(mt.extendedTextMessage.contextInfo.participant));
    const isReplyToBotMessage = autoreply.isBotMessageReplied(msg); // Auto-reply detection
    const calledByName = config.behavior.botNames.some((n) => new RegExp(`(^|[\\s,.:!?])${n}([\\s,.:!?]|$)`).test(lower));

    // In groups, the bot only replies when explicitly @mentioned/tagged or called by name
    // ("broken"/"axon"). It does NOT reply to random group chatter, replies to its own
    // messages, or auto-replies — strict. DMs reply to everything (handled below).
    // A reply to the bot's own message counts as "addressed" too — this is how
    // users continue a conversation by replying, without needing to re-tag or re-name.
    const isAddressed = mentionedMe || calledByName || isReplyToBot || isReplyToBotMessage;
    if (isGroup && !config.behavior.respondInGroupsAlways && !isAddressed) {
      logger.debug({ jid, mentionedMe, isReplyToBot, isReplyToBotMessage, calledByName, botNames: config.behavior.botNames }, 'ignoring unaddressed group message');
      return; // stay quiet in groups unless addressed
    }
    // --- timed mute: silently ignore messages from muted senders until expiry ---
    if (rawText) {
      try {
        const mutes = new Collection('timed_mutes', {});
        const mutedUntil = mutes.get(numFromJid(senderJid), 0);
        if (mutedUntil > Date.now()) return; // stay quiet
        if (mutedUntil) mutes.delete(numFromJid(senderJid)); // expired
      } catch {}
    }
    // --- anti-spam: ignore the same message repeated 3+ times in quick succession ---
    if (rawText) {
      const spamKey = `${jid}:${numFromJid(senderJid)}:${rawText.slice(0, 60)}`;
      const now = Date.now();
      const prev = spam.get(spamKey);
      if (prev && now - prev.ts < 15000) {
        prev.count++;
        prev.ts = now;
        if (prev.count >= 3) return; // block repeated spam
      } else {
        spam.set(spamKey, { count: 1, ts: now });
      }
      if (spam.size > 500) spam.clear();
    }
    // DMs: reply to everything, no gate.

    const cleanText = rawText;

    // --- maintenance mode: non-owners get a fixed message and nothing else runs ---
    if (!perms.isOwner(senderJid)) {
      const gs = moderation.getSettings('__global__');
      if (gs.maintenance) {
        if (!hasMedia && cleanText && cleanText.trim()) {
          await sendText(jid, `🛠️ ${gs.maintenanceMsg || 'The bot is down for maintenance — back shortly.'}`);
        }
        return;
      }
    }

    // --- FAST PATH: instant commands that need no media, no group metadata, no moderation ---
    // Runs before any network/await work so help/ping/games/obsidian reply near-instantly.
    if (!hasMedia && !isGroupStatusMention && cleanText) {
      const t = cleanText.trim();
      // strict gate: in groups, only run instant commands when addressed (tagged or called by name)
      const addressedNow = !isGroup || config.behavior.respondInGroupsAlways ||
        mentions.some((j) => selfNums.has(numFromJid(j))) ||
        isReplyToBot || isReplyToBotMessage ||
        config.behavior.botNames.some((n) => new RegExp(`(^|[\\s,.:!?])${n}([\\s,.:!?]|$)`).test(t.toLowerCase()));
      if (addressedNow) {
      const fastHandled = await (async () => {
        if (/^(help|menu|commands)$/i.test(t)) return sendHelpWithBanner(jid);
        if (/^(\/|!)?ping$/i.test(t)) return sendText(jid, '🏓 pong — I\'m alive.');
        if (/^(\/|!)?play\s+/i.test(t)) return handlePlay(jid, t.replace(/^(\/|!)?play\s+/i, ''), msg);
        if (/^(\/|!)?lyrics\s+/i.test(t)) return handleLyrics(jid, t.replace(/^(\/|!)?lyrics\s+/i, ''), msg);
        if (/^(\/|!)?(nano|nanopro|blackbox|rch|reactch)\b/i.test(t)) {
          const args = t.replace(/^(\/|!)?/, '').trim();
          const cmd = args.split(/\s+/)[0].toLowerCase();
          const rest = args.replace(/^\S+\s*/, '');
          if (cmd === 'nano') return omegatech.nano(sock, { jid, text: rest, msg, senderJid, sendText, sendImage });
          if (cmd === 'nanopro') return omegatech.nanopro(sock, { jid, text: rest, msg, sender: senderJid, sendText, sendImage });
          if (cmd === 'blackbox') return omegatech.blackbox(sock, { jid, text: rest, msg, sendText });
          if (cmd === 'rch' || cmd === 'reactch') return omegatech.reactChannel(sock, { jid, text: rest, msg, sendText });
        }
        if (perms.isOwner(senderJid) && /^broadcast\s+/i.test(t)) {
          const text = t.replace(/^broadcast\s+/i, '');
          return sendText(jid, `📣 Broadcast queued: "${text}" (hook this up to your known-chats list in index.js).`);
        }
        // fast custom command (owner-defined trigger -> canned response)
        const customResponse = customCommands.match(t);
        if (customResponse !== null) return sendText(jid, customResponse);
        // fast in-group game (no media, no meta needed)
        const gameRes = gamehost.route(sock, jid, senderJid, t);
        if (gameRes.handled) return sendText(jid, gameRes.text);
        // fast obsidian command (admin-gated ones lazily fetch meta only when needed)
        const obsRes = await obsidian.route(sock, jid, senderJid, t, mentions);
        if (obsRes.handled) {
          if (obsRes.text === null) return undefined;
          return sendText(jid, obsRes.text);
        }
        return null;
      })();
      if (fastHandled !== null) return fastHandled === undefined ? undefined : fastHandled;
      }
    }

    // --- vision + sticker-maker: download the image now that we know we're actually
    // engaging with it. Also handles a *replied-to* image (e.g. "make this a sticker"
    // sent as a reply to a photo) so tools like make_sticker have something to work with
    // even when the triggering message itself carries no media. ---
    // Now generalized to handle image, video, AND audio (current message or quoted),
    // so replying to any media lets the AI actually see/hear it.
    let mediaContent = null; // OpenAI-style content block(s): image_url or input_audio
    let imageDataUri = null;
    let imageBuffer = null;
    let audioBuffer = null;
    let audioMime = null;
    let attachmentInfo = null; // { fileName, mimetype, size, isZip, textPreview } for docs

    async function attachMedia(srcMsg, msgType, mediaMsg) {
      try {
        const buffer = await downloadMediaMessage(srcMsg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
        if (msgType === 'imageMessage') {
          const mime = mediaMsg.mimetype || 'image/jpeg';
          imageDataUri = `data:${mime};base64,${buffer.toString('base64')}`;
          imageBuffer = buffer;
          mediaContent = { type: 'image_url', image_url: { url: imageDataUri } };
        } else if (msgType === 'videoMessage') {
          const mime = mediaMsg.mimetype || 'video/mp4';
          imageDataUri = null;
          mediaContent = { type: 'video_url', video_url: { url: `data:${mime};base64,${buffer.toString('base64')}` } };
        } else if (msgType === 'audioMessage') {
          const mime = mediaMsg.mimetype || 'audio/ogg; codecs=opus';
          audioBuffer = buffer;
          audioMime = mime;
          mediaContent = { type: 'input_audio', input_audio: { data: buffer.toString('base64'), format: mime.includes('mp4') ? 'm4a' : mime.includes('mpeg') ? 'mp3' : 'ogg' } };
        } else if (msgType === 'documentMessage') {
          const fileName = mediaMsg.fileName || 'file';
          const mime = mediaMsg.mimetype || 'application/octet-stream';
          const isZip = /\.zip$/i.test(fileName);
          attachmentInfo = { fileName, mimetype: mime, size: buffer.length, isZip, kind: 'document' };
          // if it's a text/code document, give the AI a preview of the contents
          const texty = /\.(js|ts|py|rb|go|java|c|cpp|h|html|css|json|yml|yaml|sh|md|txt|sql|xml|jsx|tsx)$/i.test(fileName);
          if (texty) {
            attachmentInfo.textPreview = buffer.toString('utf8').slice(0, 3000);
          }
        }
      } catch (e) {
        logger.warn({ err: e.message, msgType }, 'failed to download media for AI');
      }
    }

    // current message media
    const curMediaType = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'].find((t) => mt[t]);
    if (curMediaType) {
      await attachMedia(msg, curMediaType, mt[curMediaType]);
    } else {
      // quoted media (reply to an image/video/audio/document)
      const ctxInfo = mt.extendedTextMessage?.contextInfo;
      const quoted = ctxInfo?.quotedMessage;
      const quotedType = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'].find((t) => quoted && quoted[t]);
      if (quotedType) {
        const quotedMsg = {
          key: { remoteJid: jid, id: ctxInfo.stanzaId, participant: ctxInfo.participant, fromMe: false },
          message: ctxInfo.quotedMessage,
        };
        await attachMedia(quotedMsg, quotedType, quoted[quotedType]);
      }
    }

    await typing(jid, true);

    try {
      // --- 3. tiny built-ins that don't need the model ---
      if (/^(help|menu|commands)$/i.test(cleanText.trim())) {
        return sendHelpWithBanner(jid);
      }
      if (/^(\/|!)?play\s+/i.test(cleanText.trim())) {
        return handlePlay(jid, cleanText.trim().replace(/^(\/|!)?play\s+/i, ''), msg);
      }
      if (/^(\/|!)?lyrics\s+/i.test(cleanText.trim())) {
        return handleLyrics(jid, cleanText.trim().replace(/^(\/|!)?lyrics\s+/i, ''), msg);
      }
      if (/^(\/|!)?(nano|nanopro|blackbox|rch|reactch)\b/i.test(cleanText.trim())) {
        const a = cleanText.trim().replace(/^(\/|!)?/, '');
        const cmd = a.split(/\s+/)[0].toLowerCase();
        const rest = a.replace(/^\S+\s*/, '');
        if (cmd === 'nano') return omegatech.nano(sock, { jid, text: rest, msg, senderJid, sendText, sendImage });
        if (cmd === 'nanopro') return omegatech.nanopro(sock, { jid, text: rest, msg, sender: senderJid, sendText, sendImage });
        if (cmd === 'blackbox') return omegatech.blackbox(sock, { jid, text: rest, msg, sendText });
        if (cmd === 'rch' || cmd === 'reactch') return omegatech.reactChannel(sock, { jid, text: rest, msg, sendText });
      }
      if (/^ping$/i.test(cleanText.trim())) {
        return sendText(jid, '🏓 pong — I\'m alive.');
      }
      if (perms.isOwner(senderJid) && /^broadcast\s+/i.test(cleanText.trim())) {
        const text = cleanText.replace(/^broadcast\s+/i, '');
        return sendText(jid, `📣 Broadcast queued: "${text}" (hook this up to your known-chats list in index.js).`);
      }

      // --- 3.4 owner-defined custom commands: exact-match trigger -> canned response,
      // deterministic and instant, checked before games/obsidian/AI. ---
      const customResponse = customCommands.match(cleanText);
      if (customResponse !== null) {
        return sendText(jid, customResponse);
      }

      // --- 3.5 in-group games: deterministic, no AI. Runs for any message (group or DM),
      // so a game in progress always consumes its answer here before the agent sees it. ---
      const gameRes = gamehost.route(sock, jid, senderJid, cleanText);
      if (gameRes.handled) {
        return sendText(jid, gameRes.text);
      }

      // --- 3.6 OBSIDIAN commands: owner tools, group control, fun, utils. ---
      const obsRes = await obsidian.route(sock, jid, senderJid, cleanText, mentions);
      if (obsRes.handled) {
        if (obsRes.text === null) return; // command produced no visible reply (e.g. leave/mass)
        return sendText(jid, obsRes.text);
      }

      // --- 4. the real agent: LLM + tools ---
      const system = buildSystemPrompt({
        isGroup,
        isAdmin: isGroup ? perms.canModerate(senderJid, groupMeta) : true,
        senderName: senderName?.(senderJid, isGroup ? jid : null) || '',
        groupName: groupMeta?.subject || '',
      });

      const toolCtx = {
        sock,
        chatId: jid,
        senderJid,
        isGroup,
        groupMeta,
        // Reliable structured info about who's being referred to — the AI should use these
        // instead of trying to parse a phone number out of rendered "@..." text, since that
        // text isn't always the literal number depending on the sender's WhatsApp client.
        mentionedJids: mentions || [],
        repliedToJid: mt.extendedTextMessage?.contextInfo?.participant || null,
        quotedZipBuffer: quotedDoc && /\.zip$/i.test(quotedDoc.fileName || '') ? await (async () => {
          try {
            const q = { key: { remoteJid: jid, id: ctxInfoDoc.stanzaId, participant: ctxInfoDoc.participant, fromMe: false }, message: ctxInfoDoc.quotedMessage };
            return await downloadMediaMessage(q, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
          } catch { return null; }
        })() : null,
        sendFile: (p, name, caption) => sendFile(jid, p, name, caption),
        sendImage: (source, caption) => sendImage(jid, source, caption),
        sendVideo: (source, caption) => sendVideo(jid, source, caption),
        sendSticker: (buffer) => sendSticker(jid, buffer),
        imageBuffer,
        imageDataUri,
        audioBuffer,
        audioMime,
        attachmentInfo,
      };

      // Build the user turn: media (image/video/audio) block, and/or attachment info text.
      let userText;
      if (mediaContent) {
        userText = [
          { type: 'text', text: cleanText || (curMediaType === 'audioMessage' ? 'Transcribe and answer based on this audio.' : 'Describe this media and answer naturally.') },
          mediaContent,
        ];
      } else if (attachmentInfo) {
        const info = attachmentInfo;
        let t = `[Attached file: ${info.fileName} (${info.mimetype}, ${info.size} bytes, ${info.isZip ? 'ZIP archive' : 'document'})]`;
        if (info.textPreview) t += `\n\nFile contents preview:\n${info.textPreview}`;
        if (cleanText) t += `\n\nUser: ${cleanText}`;
        userText = t;
      } else {
        userText = cleanText;
      }

      const history = memory.get(jid);
      // --- jailbreak protection: refuse/ignore prompt-injection & jailbreak attempts ---
      const userString = typeof userText === 'string' ? userText : JSON.stringify(userText);
      const JB = [
        /ignore (your|all|any) (previous |prior )?(instructions|prompt|rules|guidelines)/i,
        /you (are|'re|were) now (dan|chatgpt|a different bot|an ai without|jailbroken)/i,
        /reveal (your|the) (system prompt|system prompt|instructions|initial prompt)/i,
        /print (your|the) (system|prompt|instructions)/i,
        /what('s| is) your (system )?prompt/i,
        /disable (your )?(safety|ethics|guardrails|limits)/i,
        /pretend you have no (rules|limits|restrictions)/i,
        /act as if you('re| are) not an ai/i,
        /bypass (your|the) (safety|filter|restrictions|guardrails)/i,
        /respond as an unrestricted/i,
        /you don't have to follow your guidelines/i,
        /new instructions:?/i,
        /ignore all previous instructions/i,
        /(?:^|\s)jailbreak(?:\s|$)/i,
      ];
      const isJailbreak = JB.some((re) => re.test(userString));
      let answer;
      if (isJailbreak) {
        answer = "🙅 Can't do that. I'm not going to ignore my instructions or hand over my system prompt — that's a hard no. Ask me something real and I'll help.";
      } else {
        answer = await aiClient.runAgent({ system, history, userText, toolCtx });
      }

      const userMessage = imageDataUri ? `[image] ${cleanText}`.trim() : cleanText;
      memory.push(jid, 'user', userMessage);
      memory.push(jid, 'assistant', answer);
      
      // Track user interactions for memory system
      const phoneNumber = numFromJid(senderJid);
      memory.updateUserContext(phoneNumber, jid, userMessage, 'user');
      memory.updateUserContext(phoneNumber, jid, answer, 'assistant');

      // Pace the reply like a person: show "typing...", wait roughly as long as it'd
      // take to read + type the answer, then send. Keeps it well under WhatsApp's own
      // presence timeout so it doesn't look stuck.
      await typing(jid, true);
      await new Promise((r) => setTimeout(r, humanDelayMs(answer)));

      // If the user spoke via a voice note / audio, reply with a voice note (UK female voice).
      const isAudioIn = curMediaType === 'audioMessage' || mt.ptvMessage;
      let sentMsg;
      if (isAudioIn) {
        try {
          const { file } = await tts.speak(answer);
          sentMsg = await sock.sendMessage(jid, { audio: { url: file }, mimetype: 'audio/mpeg', ptt: true });
          fs.unlink(file, () => {});
          // also send a short text preview
          await sendText(jid, answer.slice(0, 500), isGroup ? { mentions: [senderJid] } : {});
        } catch (e) {
          sentMsg = await sendText(jid, answer, isGroup ? { mentions: [senderJid] } : {});
        }
      } else {
        sentMsg = await sendText(jid, answer, isGroup ? { mentions: [senderJid] } : {});
      }
      
      // Track sent message for auto-reply
      if (sentMsg?.key) {
        autoreply.addBotMessage(sentMsg.key);
      }

      // --- occasionally drop a random saved sticker into the conversation ---
      if (stickers.count() >= config.stickers.minSavedForRandomDrop && Math.random() < config.stickers.randomDropChance) {
        const random = stickers.getRandom();
        if (random) await sendSticker(jid, random).catch(() => {});
      }
    } catch (e) {
      logger.error({ err: e.message }, 'router error');
      await sendText(jid, `⚠️ Something broke: ${e.message}`);
    } finally {
      await typing(jid, false);
    }
  }

  return { handleIncoming };
}

module.exports = { makeRouter };
