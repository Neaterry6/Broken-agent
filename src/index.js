// index.js — entrypoint. Connects to WhatsApp, wires the agent router, and
// handles group-membership events (welcome/goodbye).
const config = require('./config');
const logger = require('./logger');
const { connect } = require('./whatsapp/connection');
const { makeRouter } = require('./core/router');
const moderation = require('./features/moderation');
const antidelete = require('./features/antidelete');
const starboard = require('./features/starboard');
const reminders = require('./features/reminders');
const birthdays = require('./features/birthdays');
const scheduledLeaderboard = require('./features/scheduledLeaderboard');
const gamehost = require('./features/gamehost');
const obsidian = require('./features/obsidian');
const names = require('./features/names');
const { Collection } = require('./db');
const { numFromJid, isGroupJid } = require('./utils/helpers');
const { flushAllSync } = require('./db');

/** Best-effort profile picture fetch — returns a URL or null (many users restrict this). */
async function getProfilePic(sock, jid) {
  try {
    return await sock.profilePictureUrl(jid, 'image');
  } catch {
    return null; // no picture, or privacy settings block it — not an error worth logging
  }
}

const { AIClient, getActiveProvider } = require('./ai/client');
const aiClient = new AIClient();

async function main() {
  logger.info('🤖 wa-agent starting...');
  const provider = getActiveProvider();
  logger.info(`   Model → ${provider.model} via ${provider.name} (${provider.baseUrl})`);

  await connect((sock) => {
    const senderNameCache = new Map();
    const senderName = (jid, groupId) => {
      const fromNames = names.getName(jid, groupId);
      if (fromNames) return fromNames;
      return senderNameCache.get(numFromJid(jid)) || '';
    };

    sock.ev.on('contacts.update', (updates) => {
      for (const u of updates) {
        if (u.id && u.notify) senderNameCache.set(numFromJid(u.id), u.notify);
      }
    });

    // capture push names from incoming messages (more reliable than contacts.update)
    sock.ev.on('messages.upsert', (m) => {
      try {
        if (m.type !== 'notify') return;
        for (const msg of m.messages || []) {
          const from = msg.key?.participant || msg.key?.remoteJid;
          if (from && msg.pushName) names.rememberPush(from, msg.pushName);
        }
      } catch {}
    });

    const router = makeRouter({ sock, aiClient, senderName });
    reminders.startScheduler(sock);
    birthdays.startScheduler(sock);
    scheduledLeaderboard.startScheduler(async (chatId, kind) => {
      const economy = require('./features/economy');
      const cardGame = require('./features/cardGame');
      const leveling = require('./features/leveling');
      const canvasFeature = require('./features/canvas');
      let title, entries;
      if (kind === 'economy') {
        title = `💰 ${economy.CUR} Leaderboard`;
        entries = economy.leaderboard(10).map((e) => ({ label: names.displayLabel(`${e.userId}@s.whatsapp.net`, chatId), value: e.balance }));
      } else if (kind === 'cards') {
        title = '🃏 Card Collection Leaderboard';
        entries = cardGame.leaderboard(10).map((e) => ({ label: names.displayLabel(`${e.userId}@s.whatsapp.net`, chatId), value: e.count }));
      } else {
        title = '⭐ Level Leaderboard';
        entries = leveling.leaderboard(10).map((e) => ({ label: names.displayLabel(`${e.userId}@s.whatsapp.net`, chatId), value: e.xp }));
      }
      if (!entries.length) return; // nothing to post yet, skip silently
      const png = await canvasFeature.leaderboardCard({ title, entries });
      await sock.sendMessage(chatId, { image: png, caption: `📅 ${title}` });
    });

    // Scheduled-message delivery: check every 15s and send any that are due.
    const schedStore = new Collection('scheduled', { list: [] });
    setInterval(async () => {
      try {
        const now = Date.now();
        const list = schedStore.get('list', []);
        const due = list.filter((x) => x.at <= now);
        if (due.length) {
          schedStore.set('list', list.filter((x) => x.at > now));
          for (const item of due) {
            try { await sock.sendMessage(item.chatId, { text: `⏰ *Scheduled:* ${item.text}` }); } catch (e) { logger.warn({ err: e.message }, 'scheduled send failed'); }
          }
        }
      } catch (e) { logger.warn({ err: e.message }, 'scheduled checker failed'); }
    }, 15000);

    // Sweep expired in-chat games so a stale trivia/scramble/etc can't block a new one.
    setInterval(() => {
      const expired = gamehost.sweepExpired();
      if (expired.length) logger.info({ chats: expired }, 'ended expired games');
    }, 5000);

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        try {
          // --- anti-delete: capture/revoke run fire-and-forget so they never delay the
          // actual command pipeline below ---
          if (msg.message?.protocolMessage?.key?.id) {
            antidelete.handleRevoke(sock, msg).catch((e) => logger.warn({ err: e.message }, 'antidelete revoke failed'));
          } else {
            antidelete.captureMessage(sock, msg).catch((e) => logger.warn({ err: e.message }, 'antidelete capture failed'));
            starboard.captureMessage(sock, msg).catch((e) => logger.warn({ err: e.message }, 'starboard capture failed'));
          }
          await router.handleIncoming(msg);
        } catch (e) {
          logger.error({ err: e.message }, 'unhandled error in message handler');
        }
      }
    });

    // --- auto-accept pending join requests, if a group has autoAcceptRequests enabled ---
    // (requires the group's "Approve New Members" setting + the bot to be a group admin)
    if (typeof sock.groupRequestParticipantsUpdate === 'function') {
      sock.ev.on('group.join-request', async (event) => {
        try {
          const groupId = event.id || event.groupId || event.jid;
          const participant = event.participant || event.jid;
          if (!groupId || !participant) return;
          const settings = moderation.getSettings(groupId);
          if (settings.autoAcceptRequests) {
            await sock.groupRequestParticipantsUpdate(groupId, [participant], 'approve');
            logger.info({ groupId, participant }, 'auto-approved pending join request');
          }
        } catch (e) {
          logger.warn({ err: e.message }, 'group.join-request handler failed');
        }
      });
    }

    // --- welcome / goodbye — tags the user(s) and, when available, sends their profile
    // picture alongside the message (falls back to text-only if privacy settings block it) ---
    sock.ev.on('group-participants.update', async (event) => {
      try {
        const { id: groupId, participants, action } = event;
        const settings = moderation.getSettings(groupId);
        const mentionTags = participants.map((p) => `@${numFromJid(p)}`).join(', ');
        // fetch the actual group subject so welcome/goodbye can use the real group name
        let groupName = 'GROUP';
        try { const meta = await sock.groupMetadata(groupId); if (meta.subject) groupName = meta.subject; } catch {}

        if (action === 'add' && settings.welcome) {
          const custom = settings.welcomeMessage && settings.welcomeMessage !== 'Welcome to the group, {mention}! 👋';
          const text = custom
            ? settings.welcomeMessage.replace('{mention}', mentionTags).replace('{group}', groupName).replace('{name}', mentionTags)
            : `╔═══════ ❖ 🥀 ❖ ═══════╗\n𝚆𝙴𝙻𝙲𝙾𝙼𝙴 𝚃𝙾 ${groupName}\n╚═══════ ❖ 🥀 ❖ ═══════╝\n\n${mentionTags}\n\n𝙽𝚊𝚖𝚎:\n𝙰𝚐𝚎: (𝙽𝚘𝚝 𝙲𝚘𝚖𝚙𝚞𝚕𝚜𝚘𝚛𝚢)\n𝙲𝚘𝚞𝚗𝚝𝚛𝚢:\n𝙷𝚘𝚋𝚋𝚢:\n𝙿𝚒𝚌/𝚅𝚒𝚍:`;
          if (settings.welcomeCard && participants.length === 1) {
            // generated visual card instead of just the raw profile picture
            try {
              const canvasFeature = require('./features/canvas');
              const names = require('./features/names');
              const memberCount = (await sock.groupMetadata(groupId).catch(() => null))?.participants?.length;
              const displayName = names.displayLabel(participants[0], groupId);
              const avatarUrl = await getProfilePic(sock, participants[0]);
              const png = await canvasFeature.welcomeCard({ name: displayName, avatarUrl, groupName, memberCount });
              await sock.sendMessage(groupId, { image: png, caption: text, mentions: participants });
            } catch (e) {
              logger.warn({ err: e.message }, 'welcome card generation failed, falling back to text');
              await sock.sendMessage(groupId, { text, mentions: participants });
            }
          } else {
            const pic = participants.length === 1 ? await getProfilePic(sock, participants[0]) : null;
            if (pic) {
              await sock.sendMessage(groupId, { image: { url: pic }, caption: text, mentions: participants });
            } else {
              await sock.sendMessage(groupId, { text, mentions: participants });
            }
          }
        }
        // banned-member guard: if a banned user is re-added, immediately remove them
        if (action === 'add') {
          for (const p of participants) {
            if (obsidian.isBanned(p)) {
              try { await sock.groupParticipantsUpdate(groupId, [p], 'remove'); } catch (e) { logger.warn({ err: e.message }, 'failed to remove banned user'); }
            }
          }
        }
        if (action === 'remove' && settings.goodbye) {
          const text = settings.goodbyeMessage.replace('{name}', mentionTags).replace('{group}', groupName);
          const pic = participants.length === 1 ? await getProfilePic(sock, participants[0]) : null;
          if (pic) {
            await sock.sendMessage(groupId, { image: { url: pic }, caption: text, mentions: participants });
          } else {
            await sock.sendMessage(groupId, { text, mentions: participants });
          }
        }
      } catch (e) {
        logger.warn({ err: e.message }, 'group-participants.update handler failed');
      }
    });

    // --- starboard: react with the group's chosen emoji enough times and the message
    // gets reposted to a designated chat (defaults to the same group). ---
    sock.ev.on('messages.reaction', async (reactions) => {
      for (const r of reactions) {
        try {
          const groupId = r.key?.remoteJid;
          const msgId = r.key?.id;
          const reactorId = r.key?.participant || r.key?.remoteJid;
          const emoji = r.reaction?.text || '';
          const remove = !emoji; // empty text = reaction removed
          if (!groupId || !msgId || !isGroupJid(groupId)) continue;

          const res = starboard.registerReaction(groupId, msgId, remove ? starboard.getSettings(groupId).emoji : emoji, reactorId, remove);
          if (!res.shouldPost) continue;

          const cached = starboard.getCached(groupId, msgId);
          const target = res.targetChatId || groupId;
          const settings = starboard.getSettings(groupId);
          const header = `${settings.emoji} *${res.count}* | starred message`;

          if (!cached) {
            await sock.sendMessage(target, { text: `${header}\n\n(original content no longer cached — nothing to repost)` });
            continue;
          }
          const label = names.displayLabel(cached.senderJid, groupId);
          const caption = `${header}\nfrom ${label}${cached.text ? `\n\n${cached.text}` : ''}`;
          if (cached.kind === 'image' && cached.buffer) {
            await sock.sendMessage(target, { image: cached.buffer, mimetype: cached.mimetype, caption });
          } else if (cached.kind === 'video' && cached.buffer) {
            await sock.sendMessage(target, { video: cached.buffer, mimetype: cached.mimetype, caption });
          } else {
            await sock.sendMessage(target, { text: caption });
          }
        } catch (e) {
          logger.warn({ err: e.message }, 'starboard: reaction handler failed');
        }
      }
    });
  });
}

main().catch((e) => {
  logger.error({ err: e.message, stack: e.stack }, 'fatal startup error');
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    logger.info(`Received ${sig}, flushing data and exiting...`);
    flushAllSync();
    process.exit(0);
  });
}
