// features/obsidian.js — deterministic, no-prefix command handlers for the
// "OBSIDIAN" feature set: owner tools, group control, fun, and utils.
// Runs BEFORE the AI agent (like gamehost) so these are instant and reliable.
//
// Deliberately NOT implemented (harassment/abuse): callbomb, call spam, DM-lag
// spam, OTP/virtual-number grabbing, group takeover, antibots, Free Fire redeem.
const { Collection } = require('../db');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);
const economy = require('./economy');
const groupAdmin = require('./groupAdmin');
const moderation = require('./moderation');
const roles = require('./roles');
const names = require('./names');
const brokenapi = require('./brokenapi');
const tts = require('./tts');
const games = require('./games');
const memory = require('../core/memory');
const websearch2 = require('./websearch2');
const scrapers = require('./scrapers');
const osint = require('./osint');

function badmodeEnabled() {
  // Permanently disabled — there is no owner toggle to bypass safety behavior.
  return false;
}
const { numFromJid, isGroupJid, chunkText } = require('../utils/helpers');
const config = require('../config');
const logger = require('../logger');

const https = require('https');
const { URL } = require('url');
function httpJson(url, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : require('http');
    const req = mod.request(u, { method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0' }, timeout }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({}); } });
    });
    req.on('error', () => resolve({}));
    req.on('timeout', () => { req.destroy(); resolve({}); });
    req.end();
  });
}

const store = new Collection('obsidian', {});
const warns = new Collection('obsidian_warns', {});
const banned = new Collection('obsidian_banned', {});
const triggers = new Collection('obsidian_triggers', {});
const memStore = new Collection('obsidian_mem', {});
const todoStore = new Collection('obsidian_todos', {});
const expenseStore = new Collection('obsidian_expenses', {});
const habitStore = new Collection('obsidian_habits', {});

function pollKey(chatId) { return chatId.replace(/[^a-z0-9@]/gi, '_'); }

function get(c) { return store.get(c, {}); }
function set(c, v) { store.set(c, v); }

// --- mode / curfew enforcement ---
// Returns true if a DM sender should be blocked (private mode or active curfew, and not owner).
function dmBlocked(senderJid, now = new Date()) {
  if (get('lockdown')) return !roles.isOwner(senderJid);
  const mode = get('mode');
  if (mode === 'private') {
    return !roles.isOwner(senderJid);
  }
  const curfew = get('curfew');
  if (curfew) {
    const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    const [sh, sm] = curfew.start.split(':').map(Number);
    const [eh, em] = curfew.end.split(':').map(Number);
    const startM = sh * 60 + sm, endM = eh * 60 + em;
    const inCurfew = startM <= endM ? (mins >= startM && mins < endM) : (mins >= startM || mins < endM);
    if (inCurfew) return !roles.isOwner(senderJid);
  }
  return false;
}

// ---------- deterministic command table ----------
// Each entry: { re, owner, admin, fn(args, ctx) -> string|null }
// owner/admin = required permission. fn returns text to send, or null to ignore.

const TRUTH = [
  'What is your biggest fear?', 'Who do you secretly admire?', 'What is your most embarrassing moment?',
  'Have you ever lied to a friend?', 'What is a secret you have never told anyone?', 'Who was your first crush?',
];
const DARE = [
  'Send a random emoji to the last person you texted.', 'Do 10 pushups now.', 'Say the alphabet backwards.',
  'Send your current wallpaper to the group.', 'Compliment the person above you.', 'Sing one line of your favorite song.',
];
const JOKES = [
  'Why do programmers prefer dark mode? Because light attracts bugs.', 'I told my computer I needed a break. Now it will not stop sending me KitKat ads.',
  'Why did the scarecrow win an award? Because he was outstanding in his field.', 'There are 10 types of people: those who understand binary and those who do not.',
  'Why do not scientists trust atoms? Because they make up everything.', 'I would tell you a UDP joke, but you might not get it.',
];
const QUOTES = [
  'The only way to do great work is to love what you do. — Steve Jobs', 'Simplicity is the ultimate sophistication. — Leonardo da Vinci',
  'It always seems impossible until it is done. — Nelson Mandela', 'Stay hungry, stay foolish. — Steve Jobs',
  'Innovation distinguishes between a leader and a follower. — Steve Jobs',
];
const RBALL = ['Yes', 'No', 'Ask again later', 'Definitely', 'Don\'t count on it', 'Very likely', 'My sources say no', 'Outlook good'];

function rnd(a) { return a[Math.floor(Math.random() * a.length)]; }

const COMMANDS = [
  // ---------- owner tools ----------
  {
    re: /^block\s+(\d+@\S+)/i, owner: true,
    fn: async (args, ctx) => {
      await ctx.sock.updateBlockStatus(args[1], 'block');
      return `🚫 Blocked ${args[1]}.`;
    },
  },
  {
    re: /^unblock\s+(\d+@\S+)/i, owner: true,
    fn: async (args, ctx) => {
      await ctx.sock.updateBlockStatus(args[1], 'unblock');
      return `✅ Unblocked ${args[1]}.`;
    },
  },
  {
    re: /^(broadcast)\s+(.+)/i, owner: true,
    fn: async (args, ctx) => {
      const text = args[2];
      // send to every group the bot is in
      let count = 0;
      try {
        const groups = await ctx.sock.groupFetchAllParticipating();
        for (const id of Object.keys(groups)) {
          try { await ctx.sock.sendMessage(id, { text }); count++; } catch {}
        }
      } catch (e) { logger.warn({ err: e.message }, 'broadcast failed'); }
      return `📣 Broadcast sent to ${count} group(s).`;
    },
  },
  {
    re: /^(leave|leave group)\b/i, owner: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'This only works in a group.';
      await groupAdmin.leaveGroup(ctx.sock, ctx.chatId);
      return null;
    },
  },
  {
    re: /^join\s+(?:https?:\/\/)?(chat\.whatsapp\.com\/[A-Za-z0-9]+)/i, owner: true,
    fn: async (args, ctx) => {
      try {
        await ctx.sock.groupAcceptInvite(args[1].split('/')[1]);
        return '✅ Joined the group.';
      } catch (e) {
        return `❌ Couldn't join: ${e.message}`;
      }
    },
  },
  {
    re: /^follow(?:channel)?\s+(?:https?:\/\/)?(whatsapp\.com\/channel\/\S+)/i, owner: true,
    fn: async (args, ctx) => {
      try {
        const inviteCode = args[1].split('/').pop();
        const meta = await ctx.sock.newsletterMetadata('invite', inviteCode);
        if (!meta?.id) return '❌ Could not resolve that channel link.';
        await ctx.sock.newsletterFollow(meta.id);
        return `✅ Followed channel: ${meta.name || meta.id}`;
      } catch (e) {
        return `❌ Couldn't follow that channel: ${e.message}\n(Needs a recent Baileys version with newsletter support — run npm update.)`;
      }
    },
  },
  {
    re: /^(restart|reboot)$/i, owner: true,
    fn: async (args, ctx) => {
      setTimeout(() => process.exit(0), 500);
      return '🔄 Restarting...';
    },
  },
  {
    re: /^(shutdown|poweroff)$/i, owner: true,
    fn: async (args, ctx) => {
      setTimeout(() => process.exit(0), 500);
      return '💤 Shutting down.';
    },
  },
  {
    re: /^uptime$/i,
    fn: async (args, ctx) => {
      const s = Math.floor(process.uptime());
      const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      return `⏱ Uptime: ${d}d ${h}h ${m}m ${sec}s`;
    },
  },
  {
    re: /^mode$/i, owner: true,
    fn: async (args, ctx) => {
      const cur = get('mode') || 'public';
      return `🔓 Current mode: *${cur}*. (private = owner only, public = everyone)`;
    },
  },
  {
    re: /^mode\s+(public|private)$/i, owner: true,
    fn: async (args, ctx) => {
      set('mode', args[1]);
      return `🔓 Mode set to *${args[1]}*.`;
    },
  },
  {
    re: /^curfew\s+(\d{2}:\d{2})\s*[-to]\s*(\d{2}:\d{2})$/i, owner: true,
    fn: async (args, ctx) => {
      set('curfew', { start: args[1], end: args[2] });
      return `🌙 Curfew set: auto-private ${args[1]}–${args[2]} UTC.`;
    },
  },
  {
    re: /^curfew\s*off$/i, owner: true,
    fn: async (args, ctx) => { set('curfew', null); return '🌙 Curfew disabled.'; },
  },
  {
    re: /^my-gc$/i, owner: true,
    fn: async (args, ctx) => {
      const groups = await ctx.sock.groupFetchAllParticipating();
      const ids = Object.keys(groups);
      if (!ids.length) return 'Not in any groups yet.';
      return '*My groups:*\n' + ids.map((id, i) => `${i + 1}. ${groups[id].subject || id}`).join('\n');
    },
  },
  {
    re: /^(contact|owner)$/i,
    fn: async (args, ctx) => {
      return `👑 *Owner*\nNumber: ${config.ownerIds[config.ownerIds.length - 1] || '—'}\nThis is the bot's master.`;
    },
  },
  {
    re: /^botinfo$/i,
    fn: async (args, ctx) => {
      return `🤖 *Broken*\nA fast, opinionated WhatsApp agent.\nGames, economy, moderation, vision, image/video gen.\nUptime: ${Math.floor(process.uptime() / 60)}m.`;
    },
  },

  // ---------- role management (owner only) ----------
  {
    re: /^addowner\s+(?:@)?(\d+)/i, owner: true,
    fn: async (args, ctx) => `👑 @${roles.addOwner(args[1])} is now an owner.`,
  },
  {
    re: /^(delowner|removeowner)\s+(?:@)?(\d+)/i, owner: true,
    fn: async (args, ctx) => {
      const n = roles.removeOwner(args[1]);
      return n ? `👑 Removed @${n} as owner.` : '❌ Can\'t remove a .env owner (edit OWNER_IDS to remove them).';
    },
  },
  {
    re: /^addsudo\s+(?:@)?(\d+)/i, owner: true,
    fn: async (args, ctx) => `🛡 @${roles.addSudo(args[1])} is now sudo (can use all admin tools).`,
  },
  {
    re: /^(delsudo|removesudo)\s+(?:@)?(\d+)/i, owner: true,
    fn: async (args, ctx) => `🛡 Removed @${roles.removeSudo(args[1])} from sudo.`,
  },
  {
    re: /^addadmin\s+(?:@)?(\d+)/i, owner: true,
    fn: async (args, ctx) => `🔧 @${roles.addAdmin(args[1])} is now a bot admin.`,
  },
  {
    re: /^(deladmin|removeadmin)\s+(?:@)?(\d+)/i, owner: true,
    fn: async (args, ctx) => `🔧 Removed @${roles.removeAdmin(args[1])} from bot admins.`,
  },
  {
    re: /^(roles|rolelist|listroles)$/i, owner: true,
    fn: async (args, ctx) => {
      const r = roles.list();
      return `*👑 Owners:* ${r.owners.length ? r.owners.map(x => '@' + x).join(', ') : '—'}\n*🛡 Sudo:* ${r.sudo.length ? r.sudo.map(x => '@' + x).join(', ') : '—'}\n*🔧 Admins:* ${r.admins.length ? r.admins.map(x => '@' + x).join(', ') : '—'}\n*📄 Static owners (.env):* ${r.staticOwners.join(', ') || '—'}`;
    },
  },

  // ---------- group control (admin/owner) ----------
  {
    re: /^(ban|banish)\s+(?:@)?(\d+)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const target = args[2] + '@s.whatsapp.net';
      banned.set(numFromJid(target), true);
      await groupAdmin.kick(ctx.sock, ctx.chatId, target);
      return `⛔ @${args[2]} banned (can't be re-added).`;
    },
  },
  {
    re: /^unban\s+(?:@)?(\d+)/i, admin: true,
    fn: async (args, ctx) => {
      banned.delete(numFromJid(args[1]));
      return `✅ @${args[1]} unbanned.`;
    },
  },
  {
    re: /^(warn)\s+(?:@)?(\d+)/i, admin: true,
    fn: async (args, ctx) => {
      const key = `${numFromJid(ctx.chatId)}:${args[2]}`;
      const count = warns.update(key, (w = 0) => w + 1);
      if (count >= 3) {
        warns.delete(key);
        await groupAdmin.kick(ctx.sock, ctx.chatId, args[2] + '@s.whatsapp.net');
        return `⚠️ @${args[2]} reached 3 warnings — removed.`;
      }
      return `⚠️ @${args[2]} warned (${count}/3).`;
    },
  },
  {
    re: /^warnings$/i, admin: true,
    fn: async (args, ctx) => {
      const out = [];
      for (const [k, v] of Object.entries(warns.all())) {
        if (k.startsWith(numFromJid(ctx.chatId) + ':')) out.push(`• @${k.split(':')[1]} — ${v}/3`);
      }
      return out.length ? '*Warnings:*\n' + out.join('\n') : 'No active warnings.';
    },
  },
  {
    re: /^resetwarn\s+(?:@)?(\d+)/i, admin: true,
    fn: async (args, ctx) => {
      warns.delete(`${numFromJid(ctx.chatId)}:${args[1]}`);
      return `✅ Warnings cleared for @${args[1]}.`;
    },
  },
  {
    re: /^seal$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      await groupAdmin.setMuted(ctx.sock, ctx.chatId, true);
      return '🔒 Group sealed — only admins can speak.';
    },
  },
  {
    re: /^unseal$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      await groupAdmin.setMuted(ctx.sock, ctx.chatId, false);
      return '🔓 Group unsealed — everyone can speak.';
    },
  },
  {
    re: /^(anoint|promote)\s+(?:@)?(\d+)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      await groupAdmin.promote(ctx.sock, ctx.chatId, args[2] + '@s.whatsapp.net');
      return `👑 @${args[2]} promoted to admin.`;
    },
  },
  {
    re: /^(disgrace|demote)\s+(?:@)?(\d+)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      await groupAdmin.demote(ctx.sock, ctx.chatId, args[2] + '@s.whatsapp.net');
      return `📉 @${args[2]} demoted.`;
    },
  },
  {
    re: /^(mass|summon)\s+(.+)$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const ids = await groupAdmin.tagAllMentions(ctx.sock, ctx.chatId);
      const text = args[2];
      await ctx.sock.sendMessage(ctx.chatId, { text, mentions: ids });
      return null;
    },
  },
  {
    re: /^(tagall|tag\s+all|tag\s+everyone)(?:\s*(?::|-)?\s*(.+))?$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const ids = await groupAdmin.tagAllMentions(ctx.sock, ctx.chatId);
      const text = (args[2] || '').trim();
      const mentionText = ids.map((id) => '@' + numFromJid(id)).join(' ');
      await ctx.sock.sendMessage(ctx.chatId, { text: (text ? text + '\n\n' : '') + mentionText, mentions: ids });
      return null;
    },
  },
  {
    re: /^(hidetag|hiddentag|pingall|notifyall)(?:\s*(?::|-)?\s+(.+))?$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const ids = await groupAdmin.tagAllMentions(ctx.sock, ctx.chatId);
      const text = (args[2] || '').trim();
      if (!text) return '❌ Add a message: e.g. "hidetag check this out".';
      // hidden tag: send the text with all mentions attached so everyone pings,
      // but don't render the @names visibly in the body.
      await ctx.sock.sendMessage(ctx.chatId, { text, mentions: ids });
      return null;
    },
  },
  {
    re: /^(tag|mention)\s+(?:@)?(\d+)(?:\s+(.+))?$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const target = await groupAdmin.memberJid(ctx.sock, ctx.chatId, args[2]);
      const text = (args[3] || '').trim();
      const mentionText = '@' + numFromJid(target);
      await ctx.sock.sendMessage(ctx.chatId, { text: (text ? text + ' ' : '') + mentionText, mentions: [target] });
      return null;
    },
  },
  {
    re: /^shield$/i, admin: true,
    fn: async (args, ctx) => {
      set('shield', true);
      return '🛡 Shield on — you can\'t be kicked/banned/demoted.';
    },
  },
  {
    re: /^unshield$/i, admin: true,
    fn: async (args, ctx) => {
      set('shield', false);
      return '🛡 Shield off.';
    },
  },
  {
    re: /^dossier$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const meta = await groupAdmin.getMetadata(ctx.sock, ctx.chatId);
      const admins = (meta.participants || []).filter(p => p.admin);
      return `🗂 *Dossier: ${meta.subject}*\nMembers: ${meta.participants?.length || 0}\nAdmins: ${admins.map(a => '@' + numFromJid(a.id)).join(', ') || 'none'}\nOwner: @${numFromJid(meta.owner || '')}\nCreated: ${new Date(meta.creation * 1000).toLocaleDateString()}`;
    },
  },
  {
    re: /^(remember|teach)\s+(\S+)\s*[=:]\s*(.+)/i, admin: true,
    fn: async (args, ctx) => {
      triggers.set(`${numFromJid(ctx.chatId)}:${args[2].toLowerCase()}`, args[3]);
      return `🧠 Remembered: "${args[2]}" → "${args[3]}"`;
    },
  },
  {
    re: /^forget\s+(\S+)/i, admin: true,
    fn: async (args, ctx) => {
      triggers.delete(`${numFromJid(ctx.chatId)}:${args[1].toLowerCase()}`);
      return `🗑 Forgot "${args[1]}".`;
    },
  },
  {
    re: /^(welcome|goodbye)\s*$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const s = moderation.getSettings(ctx.chatId);
      const isWelcome = /^welcome/.test(args[0] || 'welcome');
      const cur = isWelcome ? !!s.welcome : !!s.goodbye;
      moderation.updateSettings(ctx.chatId, isWelcome ? { welcome: !cur } : { goodbye: !cur });
      return `👋 ${isWelcome ? 'Welcome' : 'Goodbye'} messages ${cur ? 'OFF' : 'ON'}.`;
    },
  },
  {
    re: /^antilink$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const s = moderation.getSettings(ctx.chatId);
      const cur = !!s.antigrouplink;
      moderation.updateSettings(ctx.chatId, { antigrouplink: !cur });
      return `🔗 Antilink ${cur ? 'OFF' : 'ON'}.`;
    },
  },

  // ---------- per-group settings engine: `set <setting> <value>` ----------
  {
    re: /^set\s+(antilink|antigrouplink|antitag|antibadword|antiflood|antipromo|antimedia|antisticker|antidelete|antifake|antispam|anti-spam|antiporn)\s+(kick|delete|warn|off|on)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const key = args[1].toLowerCase().replace('-', '');
      const val = args[2].toLowerCase();
      const action = val === 'on' ? 'warn' : val;
      moderation.updateSettings(ctx.chatId, { [`${key}Action`]: action, [`${key}`]: action !== 'off' });
      return `⚙️ ${args[1]} set to ${action === 'off' ? 'OFF' : action.toUpperCase()}.`;
    },
  },
  {
    re: /^set\s+(welcome|welcomecard|goodbye|verify|verify-on-join|autosticker|autoaccept|auto-accept|auto-reply|selfnote|sticker-reply|always-respond|respond-dm|respondalways|antifake|antidelete|antispam)\s+(on|off)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const key = args[1].toLowerCase().replace(/-/g, '');
      const on = args[2].toLowerCase() === 'on';
      const map = { verifyonjoin: 'verifyOnJoin', autosticker: 'autosticker', autoaccept: 'autoAcceptRequests', autoaccept: 'autoAcceptRequests', alwaysrespond: 'alwaysRespond', responddm: 'respondDm', verify: 'verifyOnJoin', antifake: 'antifake', antidelete: 'antidelete', antispam: 'antispam', selfnote: 'selfnote', stickerreply: 'stickerReply', autoreply: 'autoReply', welcomecard: 'welcomeCard' };
      const key2 = map[key] || key;
      moderation.updateSettings(ctx.chatId, { [key2]: on });
      return `⚙️ ${args[1]} ${on ? 'ON' : 'OFF'}.`;
    },
  },
  {
    re: /^set\s+(slowmode|maxwarns|floodmax|floodwindow|antitagthreshold|welcometimeout|maxmembers|cooldown|message-cooldown|mute-on-join)\s+(\d+)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const key = args[1].toLowerCase().replace(/-/g, '');
      const n = parseInt(args[2], 10);
      const map = { slowmode: 'slowmode', maxwarns: 'maxWarns', floodmax: 'floodMax', floodwindow: 'floodWindow', antitagthreshold: 'antitagThreshold', welcometimeout: 'welcomeTimeout', maxmembers: 'maxMembers', cooldown: 'messageCooldown', messagecooldown: 'messageCooldown', muteonjoin: 'muteOnJoin' };
      moderation.updateSettings(ctx.chatId, { [map[key] || key]: n });
      return `⚙️ ${args[1]} = ${n}.`;
    },
  },
  {
    re: /^set\s+(prefix|tagall-style|tagallstyle|lang|timezone|currency|welcomemsg|goodbyemsg|leavemsg|rules|badge)\s+(.+)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const key = args[1].toLowerCase().replace(/-/g, '');
      const val = args[2].trim();
      const map = { prefix: 'prefix', tagallstyle: 'tagallStyle', tagallstyle: 'tagallStyle', lang: 'lang', timezone: 'timezone', currency: 'currency', welcomemsg: 'welcomeMessage', goodbyemsg: 'goodbyeMessage', leavemsg: 'goodbyeMessage', rules: 'rules', badge: 'badge' };
      moderation.updateSettings(ctx.chatId, { [map[key] || key]: val });
      return `⚙️ ${args[1]} set.`;
    },
  },
  {
    re: /^(get settings|set status|settings)$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const s = moderation.getSettings(ctx.chatId);
      const lines = [];
      for (const [k, v] of Object.entries(s)) {
        if (typeof v === 'object') continue;
        lines.push(`• ${k}: ${v}`);
      }
      return `⚙️ *Group settings:*\n${lines.join('\n')}`;
    },
  },
  {
    re: /^set default$/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const { DEFAULTS } = require('./moderation');
      moderation.updateSettings(ctx.chatId, { ...DEFAULTS });
      return `⚙️ Reset to defaults.`;
    },
  },
  {
    re: /^set\s+(disable|enable)\s+(\w+)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const action = args[1].toLowerCase();
      const cmd = args[2].toLowerCase();
      const s = moderation.getSettings(ctx.chatId);
      const disabled = s.disabledCommands || [];
      const newList = action === 'disable' ? [...new Set([...disabled, cmd])] : disabled.filter((c) => c !== cmd);
      moderation.updateSettings(ctx.chatId, { disabledCommands: newList });
      return `⚙️ ${cmd} ${action}d.`;
    },
  },
  // ---------- economy ----------
  {
    re: /^(bal|balance|coins|wallet)\s*$/i,
    fn: async (a, ctx) => `💰 *Your balance:* ${economy.getBalance(numFromJid(ctx.senderJid))} ${economy.CUR}. Try "daily" and "work" to earn more.`,
  },
  {
    re: /^daily$/i,
    fn: async (a, ctx) => {
      const r = economy.claimDaily(numFromJid(ctx.senderJid));
      return r.ok ? `🎁 Daily claimed: +${r.amount} ${economy.CUR}! Balance: ${r.balance}` : `⏳ Daily already claimed. Come back in ${Math.ceil(r.seconds / 60)} min.`;
    },
  },
  {
    re: /^work$/i,
    fn: async (a, ctx) => {
      const r = economy.work(numFromJid(ctx.senderJid));
      return r.ok ? `💼 ${r.text} +${r.amount} ${economy.CUR}. Balance: ${r.balance}` : `⏳ Rest up — work again in ${Math.ceil(r.seconds / 60)} min.`;
    },
  },
  {
    re: /^(pay|give|transfer)\s+@?(\d+)\s+([\d.,]+[kmb]?)/i,
    fn: async (a, ctx) => {
      const to = a[2].replace(/\D/g, '');
      const mult = /k$/i.test(a[3]) ? 1000 : /m$/i.test(a[3]) ? 1000000 : 1;
      const amount = Math.floor(parseFloat(a[3]) * mult);
      if (amount <= 0) return '❌ Enter a valid amount.';
      try {
        const r = economy.transfer(numFromJid(ctx.senderJid), to, amount);
        return `💸 Sent ${amount} ${economy.CUR} to ${to}. Your balance: ${r.from}`;
      } catch (e) { return `❌ ${e.message}`; }
    },
  },
  {
    re: /^levels$/i,
    fn: async (a, ctx) => {
      const lb = economy.leaderboard(10);
      if (!lb.length) return 'No balances yet.';
      return '🏆 *Coin leaderboard:*\n' + lb.map((u, i) => `${i + 1}. ${u.id}: ${u.balance} ${economy.CUR}`).join('\n');
    },
  },
  {
    re: /^steal$/i,
    fn: async (a, ctx) => {
      const c = stickers.count();
      return `📚 I've saved ${c} stickers. Reply to any sticker with "make-sticker" flow or just keep sending them — they get added.`;
    },
  },
  {
    re: /^set\s+(admin-only|owner-only)\s+(\w+)/i, admin: true,
    fn: async (args, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const level = args[1].toLowerCase();
      const cmd = args[2].toLowerCase();
      const s = moderation.getSettings(ctx.chatId);
      const key = level === 'owner-only' ? 'ownerOnlyCommands' : 'adminOnlyCommands';
      const list = s[key] || [];
      moderation.updateSettings(ctx.chatId, { [key]: [...new Set([...list, cmd])] });
      return `⚙️ ${cmd} → ${level}.`;
    },
  },
  {
    re: /^(?:dm|text|message)\s+@?(\d+)\s+(.+)/i, owner: true,
    fn: async (args, ctx) => {
      const targetNum = args[1].replace(/\D/g, '');
      const msg = args[2].trim();
      try {
        await ctx.sock.sendMessage(`${targetNum}@s.whatsapp.net`, { text: msg });
        return `📨 DM sent to ${targetNum}.`;
      } catch (e) { return `❌ Could not DM ${targetNum}: ${e.message}`; }
    },
  },
  {
    re: /^block\s+@?(\d+)/i, owner: true,
    fn: async (args, ctx) => {
      const targetNum = args[1].replace(/\D/g, '');
      try {
        await ctx.sock.updateBlockStatus(`${targetNum}@s.whatsapp.net`, 'block');
        return `🚫 Blocked ${targetNum}.`;
      } catch (e) { return `❌ Could not block: ${e.message}`; }
    },
  },
  {
    re: /^unblock\s+@?(\d+)/i, owner: true,
    fn: async (args, ctx) => {
      const targetNum = args[1].replace(/\D/g, '');
      try {
        await ctx.sock.updateBlockStatus(`${targetNum}@s.whatsapp.net`, 'unblock');
        return `✅ Unblocked ${targetNum}.`;
      } catch (e) { return `❌ Could not unblock: ${e.message}`; }
    },
  },
  {
    re: /^(viewonce|view once|reveal|open once)\s*$/i, owner: true,
    fn: async (args, ctx) => {
      // handled in router for media replies; this is a fallback/confirmation
      return '🔓 Reply to a view-once image/video with "open" to reveal it.';
    },
  },

  // ---------- fun ----------
  { re: /^8ball\s+(.+)/i, fn: async (a) => `🎱 ${rnd(RBALL)}` },
  { re: /^dare$/i, fn: async (a) => `🔥 Dare: ${rnd(DARE)}` },
  { re: /^truth$/i, fn: async (a) => `💬 Truth: ${rnd(TRUTH)}` },
  { re: /^dice$/i, fn: async (a) => `🎲 You rolled a ${Math.floor(Math.random() * 6) + 1}` },
  { re: /^flip$/i, fn: async (a) => `🪙 ${Math.random() < 0.5 ? 'Heads' : 'Tails'}` },
  { re: /^joke$/i, fn: async (a) => `😂 ${rnd(JOKES)}` },
  { re: /^quote$/i, fn: async (a) => `📜 ${rnd(QUOTES)}` },
  {
    re: /^rps\s+(rock|paper|scissors)$/i,
    fn: async (a) => {
      const beats = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
      const bot = rnd(['rock', 'paper', 'scissors']);
      const user = a[1].toLowerCase();
      if (bot === user) return `✊✋✌️ Tie — we both chose ${bot}.`;
      return beats[bot] === user ? `🏆 I chose ${bot}. You win!` : `💀 I chose ${bot}. I win!`;
    },
  },

  // ---------- utils ----------
  {
    re: /^calc\s+(.+)/i,
    fn: async (a) => {
      try {
        const { create, all } = require('mathjs');
        const math = create(all, {});
        const expr = a[1].replace(/[^0-9+\-*/().%\s^eE]/g, '');
        const result = math.evaluate(expr);
        return `🧮 ${a[1]} = ${result}`;
      } catch { return '❌ Could not compute that.'; }
    },
  },
  {
    re: /^time$/i,
    fn: async (a) => `🕐 ${new Date().toUTCString()}`,
  },
  {
    re: /^(?:set\s+)?(?:my\s+)?name\s+(.+)/i,
    fn: async (a, ctx) => {
      const name = a[1].trim().replace(/[<>]/g, '').slice(0, 30);
      if (isGroupJid(ctx.chatId)) {
        names.rememberGroupNick(ctx.senderJid, ctx.chatId, name);
        return `📛 Noted, I'll call you *${name}* in this group.`;
      }
      names.rememberPush(ctx.senderJid, name);
      return `📛 Noted, I'll call you *${name}*.`;
    },
  },
  {
    re: /^my\s*name$/i,
    fn: async (a, ctx) => {
      const name = names.getName(ctx.senderJid, isGroupJid(ctx.chatId) ? ctx.chatId : null);
      return name ? `📛 I know you as *${name}*.` : `📛 I don't have a name for you yet — try "set my name <name>".`;
    },
  },
  {
    re: /^(?:play|play song)\s+(.+)/i,
    fn: async (a, ctx) => {
      const query = a[1].trim();
      const song = await brokenapi.searchSong(query);
      if (!song.ok) return `❌ Couldn't find that song: ${song.error || 'no result'}`;
      // Link-only — no download/redistribution of YouTube audio.
      return `🎵 *${song.title}* — ${song.duration || ''} (from ${song.source || 'YouTube'})\n${song.url}`;
    },
  },
  {
    re: /^(?:lyrics|lyric)\s+(.+)/i,
    fn: async (a, ctx) => {
      // accept "lyrics artist - title" or "lyrics title" (artist guessed empty)
      const q = a[1].trim();
      let artist = '', title = q;
      const dash = q.split(/\s+-\s+/);
      if (dash.length === 2) { artist = dash[0].trim(); title = dash[1].trim(); }
      const res = await brokenapi.getLyrics(artist, title);
      if (!res || res.ok !== true) return `❌ No lyrics found: ${res?.error || 'unknown'}`;
      // Full lyrics not reproduced (copyright) — point to a licensed source instead.
      return `🎶 *${res.title}* — ${res.artist}\n\nFull lyrics not sent here (copyright) — check Genius or a lyrics app for the full text.`;
    },
  },
  {
    re: /^(?:music|song|searchmusic|findmusic)\s+(.+)/i,
    fn: async (a, ctx) => {
      const res = await brokenapi.searchMusic(a[1].trim());
      if (!res || res.ok !== true || !res.spotify?.results?.length) return '❌ No music found.';
      const out = res.spotify.results.slice(0, 5).map((r) => `• *${r.title}* — ${r.artist} (${r.album || ''})`).join('\n');
      return `🎧 *Search: ${res.query}*\n${out}\n\nSay "play <song>" to hear one!`;
    },
  },
  {
    re: /^(?:vn|voice\s*note|voice|say|speak)\s+(.+)/i,
    fn: async (a, ctx) => {
      const text = a[1].trim();
      try {
        const { file } = await tts.speak(text);
        await ctx.sock.sendMessage(ctx.chatId, {
          audio: { url: file }, mimetype: 'audio/mpeg', ptt: true,
        });
        fs.unlink(file, () => {});
        return null; // audio already sent — no text reply needed
      } catch (e) {
        return `❌ Couldn't make a voice note: ${e.message}`;
      }
    },
  },
  {
    re: /^convert\s+(\d+(?:\.\d+)?)\s*(\w+)\s*(?:to|in|→)\s*(\w+)/i,
    fn: async (a) => {
      try {
        const { create, all } = require('mathjs');
        const math = create(all, {});
        const res = math.unit(a[1] + ' ' + a[2]).to(a[3]);
        return `💱 ${a[1]} ${a[2]} = ${res.toString()}`;
      } catch { return '❌ Could not convert (try e.g. "convert 10 usd to eur" or "convert 5 km to miles").'; }
    },
  },
  {
    re: /^status\s*(?:save)?\s+(.+)/i,
    fn: async (a, ctx) => {
      await ctx.sock.sendMessage('status@broadcast', { text: a[1] });
      return '📤 Status posted.';
    },
  },

  // ---------- info & ops (v8) ----------
  {
    re: /^id$/i,
    fn: async (a, ctx) => `🪪 Your ID: ${numFromJid(ctx.senderJid)}\nChat ID: ${ctx.chatId}`,
  },
  {
    re: /^qrcode\s+(.+)/i,
    fn: async (a, ctx) => {
      const text = a[1].trim();
      const url = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(text)}`;
      try {
        const tmp = require('os').tmpdir() + '/qr_' + Date.now() + '.png';
        await execFileP('curl', ['-sL', '-o', tmp, url]);
        if (fs.existsSync(tmp) && fs.statSync(tmp).size > 100) {
          await ctx.sock.sendMessage(ctx.chatId, { image: { url: tmp }, caption: '🔳 QR for: ' + text });
          fs.unlink(tmp, () => {});
          return null;
        }
        return '❌ Could not generate QR.';
      } catch { return '❌ QR generation failed.'; }
    },
  },
  {
    re: /^shorten\s+(.+)/i,
    fn: async (a, ctx) => {
      const url = a[1].trim();
      try {
        const r = await brokenapi.generic('/api/dev/url/encode', { url });
        if (r && r.ok) return `🔗 Shortened: ${r.shortUrl || r.url || JSON.stringify(r).slice(0, 200)}`;
        return `🔗 ${url}`;
      } catch { return '❌ Shorten failed.'; }
    },
  },
  {
    re: /^(news|headlines)\s*(.+)?/i,
    fn: async (a, ctx) => {
      const q = (a[2] || '').trim() || 'technology';
      try {
        const r = await httpJson(`https://gnews.io/api/v4/top-headlines?q=${encodeURIComponent(q)}&lang=en&token=test`);
        const arts = (r && r.articles) || [];
        if (!arts.length) return `❌ No news for "${q}".`;
        return `📰 *News: ${q}*\n` + arts.slice(0, 5).map((x) => `• ${x.title}`).join('\n');
      } catch { return '❌ Could not fetch news.'; }
    },
  },
  {
    re: /^track\s+(.+)/i,
    fn: async (a, ctx) => {
      const sym = a[1].trim().toUpperCase();
      try {
        const r = await httpJson(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(sym.toLowerCase())}&vs_currencies=usd&include_24hr_change=true`);
        const id = Object.keys(r || {})[0];
        if (!id) return `❌ No crypto "${sym}".`;
        const p = r[id];
        return `📈 *${id}*\nPrice: $${p.usd}\n24h: ${(p.usd_24h_change ?? 0).toFixed(2)}%`;
      } catch { return '❌ Could not track that.'; }
    },
  },
  {
    re: /^(crypto|topcrypto)$/i,
    fn: async (a, ctx) => {
      try {
        const r = await httpJson('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=5&page=1');
        if (!Array.isArray(r) || !r.length) return '❌ Could not fetch crypto.';
        return '💰 *Top Crypto*\n' + r.map((c) => `• ${c.name} (${c.symbol.toUpperCase()}) — $${c.current_price} (${(c.price_change_percentage_24h ?? 0).toFixed(1)}%)`).join('\n');
      } catch { return '❌ Could not fetch crypto.'; }
    },
  },
  {
    re: /^fact$/i,
    fn: async (a, ctx) => {
      try {
        const r = await httpJson('https://uselessfacts.jsph.pl/api/v2/facts/random');
        return `💡 ${r.text || 'Here is a random fact!'}`;
      } catch { return '💡 Did you know? Honey never spoils.'; }
    },
  },
  {
    re: /^stats$/i,
    fn: async (a, ctx) => {
      const s = Math.floor(process.uptime());
      const g = (games.leaderboard() || []).length;
      return `📊 *Broken Stats*\nUptime: ${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h ${Math.floor((s % 3600) / 60)}m\nGames: ${g}\nMessages handled: ${process._msgCount || 0}`;
    },
  },
  {
    re: /^ctx$/i,
    fn: async (a, ctx) => {
      const hist = memory ? memory.get(ctx.chatId) : [];
      const approx = JSON.stringify(hist).length;
      return `🧠 *Context*\nHistory entries: ${hist.length}\nApprox tokens in history: ${Math.round(approx / 4)}\n(limit ~12 turns auto-trimmed)`;
    },
  },
  {
    re: /^compact$/i,
    fn: async (a, ctx) => {
      if (memory && memory.clear) memory.clear(ctx.chatId);
      return '🧹 Context compacted — conversation history cleared.';
    },
  },
  {
    re: /^clear-media$/i, admin: true,
    fn: async (a, ctx) => {
      const dirs = [require('os').tmpdir()];
      let cleared = 0;
      for (const d of dirs) {
        try {
          for (const f of fs.readdirSync(d)) {
            if (/^(broken-|wabot-)/.test(f)) { fs.rmSync(d + '/' + f, { recursive: true, force: true }); cleared++; }
          }
        } catch {}
      }
      return `🧹 Cleared ${cleared} temp folder(s).`;
    },
  },
  {
    re: /^clean$/i, admin: true,
    fn: async (a, ctx) => {
      let cleared = 0;
      const d = require('os').tmpdir();
      try { for (const f of fs.readdirSync(d)) { if (/^(broken-|wabot-)/.test(f)) { fs.rmSync(d + '/' + f, { recursive: true, force: true }); cleared++; } } } catch {}
      return `🧹 Full temp wipe done (${cleared} folders).`;
    },
  },
  {
    re: /^remember\s+(.+)/i,
    fn: async (a, ctx) => {
      const fact = a[1].trim();
      const list = memStore.get(numFromJid(ctx.senderJid), []);
      list.push({ text: fact, at: Date.now() });
      memStore.set(numFromJid(ctx.senderJid), list.slice(-100));
      return `🧠 Noted: "${fact}"`;
    },
  },
  {
    re: /^(facts|myfacts)$/i,
    fn: async (a, ctx) => {
      const list = memStore.get(numFromJid(ctx.senderJid), []);
      if (!list.length) return 'No remembered facts yet.';
      return '🧠 *Your facts:*\n' + list.map((f, i) => `${i + 1}. ${f.text}`).join('\n');
    },
  },
  {
    re: /^scamcheck\s+(.+)/i,
    fn: async (a, ctx) => {
      const target = a[1].trim();
      const sussy = /(free\s*money|click\s*here|congratulations\s*you'?ve\s*won|claim\s*your\s*prize|verify\s*your\s*account|urgent|wire\s*transfer)/i;
      const risk = sussy.test(target) ? '⚠️ High risk — looks like a scam pattern.' : '✅ No obvious scam patterns detected.';
      return `🔍 *Scam check*\nTarget: ${target.slice(0, 80)}\n${risk}`;
    },
  },
  {
    re: /^lockdown$/i, owner: true,
    fn: async (a, ctx) => {
      set('lockdown', true);
      return '🔒 Lockdown ON — only the owner can DM the bot.';
    },
  },
  {
    re: /^unlockdown$/i, owner: true,
    fn: async (a, ctx) => {
      set('lockdown', false);
      return '🔓 Lockdown OFF.';
    },
  },
  {
    re: /^todo\s+(.+)/i,
    fn: async (a, ctx) => {
      const task = a[1].trim();
      const list = todoStore.get(numFromJid(ctx.senderJid), []);
      list.push({ text: task, done: false, at: Date.now() });
      todoStore.set(numFromJid(ctx.senderJid), list.slice(-100));
      return `✅ Added todo: "${task}" (${list.length} total)`;
    },
  },
  {
    re: /^todos$/i,
    fn: async (a, ctx) => {
      const list = todoStore.get(numFromJid(ctx.senderJid), []);
      if (!list.length) return 'No todos yet. Try "todo <task>".';
      return '📋 *Your todos:*\n' + list.map((t, i) => `${i + 1}. ${t.done ? '✅' : '⬜'} ${t.text}`).join('\n');
    },
  },
  {
    re: /^schedule\s+(.+?)\s+(?:in|at)\s+(.+)/i, owner: true,
    fn: async (a, ctx) => {
      const msgText = a[1].trim();
      const when = a[2].trim();
      let ms = 0;
      const inMatch = when.match(/^(\d+)\s*(s|m|h|min|sec|secs|mins|hrs|hour|minute|second)?s?\s*$/i);
      if (inMatch) {
        const n = parseInt(inMatch[1], 10);
        const unit = (inMatch[2] || 'm').toLowerCase().replace(/s$/,'');
        ms = unit === 's' ? n * 1000 : unit === 'h' ? n * 3600000 : n * 60000;
      } else {
        // "at HH:MM" or "at HH:MM AM/PM"
        const tm = when.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
        if (tm) {
          let h = parseInt(tm[1], 10), min = parseInt(tm[2], 10);
          const ap = (tm[3] || '').toLowerCase();
          if (ap === 'pm' && h < 12) h += 12;
          if (ap === 'am' && h === 12) h = 0;
          const now = new Date();
          const target = new Date(now); target.setHours(h, min, 0, 0);
          ms = target - now;
          if (ms <= 0) ms += 86400000;
        }
      }
      if (!ms || ms < 1000) return '❌ Could not parse that time. Try "schedule <msg> in 10 min" or "schedule <msg> at 6:30pm".';
      const { Collection } = require('../db');
      const schedStore = new Collection('scheduled', { list: [] });
      const list = schedStore.get('list', []);
      list.push({ chatId: ctx.chatId, text: msgText, at: Date.now() + ms, id: 's' + Date.now() });
      schedStore.set('list', list.slice(-200));
      return `⏰ Scheduled for ${new Date(Date.now() + ms).toLocaleTimeString()} (${Math.round(ms/60000)} min from now).`;
    },
  },
  {
    re: /^backup$/i, owner: true,
    fn: async (a, ctx) => {
      const AdmZip = require('adm-zip');
      const zip = new AdmZip();
      const dir = path.join(__dirname, '..', '..', 'data');
      if (fs.existsSync(dir)) {
        for (const f of fs.readdirSync(dir)) {
          try { zip.addFile('data/' + f, fs.readFileSync(path.join(dir, f))); } catch {}
        }
      }
      const out = path.join(os.tmpdir(), `backup_${Date.now()}.zip`);
      zip.writeZip(out);
      const buf = fs.readFileSync(out);
      await ctx.sock.sendMessage(ctx.chatId, { document: buf, mimetype: 'application/zip', fileName: `backup-${Date.now()}.zip`, caption: '💾 Bot backup (config, memory, economy, notes)' });
      fs.unlink(out, () => {});
      return null;
    },
  },
  {
    re: /^visit\s+(.+)/i,
    fn: async (a, ctx) => {
      const url = a[1].trim().startsWith('http') ? a[1].trim() : 'https://' + a[1].trim();
      try {
        const https = require('https');
        return await new Promise((resolve) => {
          const mod = url.startsWith('https') ? https : require('http');
          const req = mod.request(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 15000 }, (res) => {
            let data = '';
            res.setEncoding('utf8');
            res.on('data', (c) => (data += c));
            res.on('end', () => {
              const isJson = /application\/json/.test(res.headers['content-type'] || '');
              if (isJson) resolve(`🌐 *${url}*\n${data.slice(0, 1500)}`);
              else {
                // strip tags for a readable text preview
                const text = data.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                resolve(`🌐 *${url}*\n${text.slice(0, 1500) || '(empty page)'}`);
              }
            });
          });
          req.on('error', () => resolve(`🌐 Could not fetch ${url}.`));
          req.on('timeout', () => { req.destroy(); resolve(`🌐 Timed out fetching ${url}.`); });
          req.end();
        });
      } catch { return `🌐 Could not fetch ${url}.`; }
    },
  },
  {
    re: /^imgsearch\s+(.+)/i,
    fn: async (a, ctx) => {
      const q = a[1].trim();
      const url = `https://source.unsplash.com/600x400/?${encodeURIComponent(q)}`;
      try {
        await ctx.sock.sendMessage(ctx.chatId, { image: { url }, caption: `🖼 ${q}` });
        return null;
      } catch { return '❌ Could not fetch image.'; }
    },
  },
  {
    re: /^define\s+(.+)/i,
    fn: async (a, ctx) => {
      const word = a[1].trim();
      const r = await httpJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
      if (Array.isArray(r) && r[0] && r[0].meanings) {
        const defs = r[0].meanings.slice(0, 2).map((m) => `• (${m.partOfSpeech}) ${m.definitions[0]?.definition || ''}`).join('\n');
        return `📖 *${word}*\n${defs}`;
      }
      return `❌ No definition found for "${word}".`;
    },
  },
  {
    re: /^expense\s+(.+)/i,
    fn: async (a, ctx) => {
      const entry = a[1].trim();
      const m = entry.match(/^(.+?)\s+([\d.]+)$/);
      if (!m) return '❌ Usage: expense <label> <amount>, e.g. "expense lunch 15.50"';
      const list = expenseStore.get(numFromJid(ctx.senderJid), []);
      list.push({ label: m[1].trim(), amount: parseFloat(m[2]), at: Date.now() });
      expenseStore.set(numFromJid(ctx.senderJid), list.slice(-200));
      const total = list.reduce((s, x) => s + x.amount, 0);
      return `💰 Logged ${m[1].trim()}: ${m[2]}. Total: ${total.toFixed(2)}`;
    },
  },
  {
    re: /^expenses$/i,
    fn: async (a, ctx) => {
      const list = expenseStore.get(numFromJid(ctx.senderJid), []);
      if (!list.length) return 'No expenses logged yet. Try "expense <label> <amount>".';
      const total = list.reduce((s, x) => s + x.amount, 0);
      return '💰 *Expenses:*\n' + list.slice(-10).map((x) => `• ${x.label}: ${x.amount}`).join('\n') + `\n\nTotal: ${total.toFixed(2)}`;
    },
  },
  {
    re: /^summary$/i,
    fn: async (a, ctx) => {
      const hist = memory.get(ctx.chatId) || [];
      if (!hist.length) return 'No conversation history to summarize.';
      const recent = hist.slice(-6).map((h) => `${h.role}: ${h.content}`).join('\n');
      return `📝 *Recent conversation:*\n${recent.slice(0, 1500)}`;
    },
  },
  {
    re: /^update$/i, owner: true,
    fn: async (a, ctx) => {
      try {
        const r = await httpJson('https://api.github.com/repos/your-repo/broken/commits?per_page=1');
        return '🔄 Latest bot version info not configured for auto-update. Manual: pull latest code and restart.';
      } catch { return '🔄 Could not check for updates.'; }
    },
  },
  {
    re: /^debug$/i, owner: true,
    fn: async (a, ctx) => {
      const mem = process.memoryUsage();
      return `🔧 *Debug*\nUptime: ${Math.floor(process.uptime())}s\nRSS: ${Math.round(mem.rss / 1048576)}MB\nHeap: ${Math.round(mem.heapUsed / 1048576)}MB\nMsgCount: ${process._msgCount || 0}\nNode: ${process.version}`;
    },
  },
  {
    re: /^logs$/i, owner: true,
    fn: async (a, ctx) => {
      try {
        const logFile = path.join(__dirname, '..', '..', 'logs.txt');
        if (fs.existsSync(logFile)) return `📄 Recent logs:\n${fs.readFileSync(logFile, 'utf8').slice(-1500)}`;
      } catch {}
      return '📄 No log file found.';
    },
  },
  {
    re: /^stats$/i, owner: true,
    fn: async (a, ctx) => {
      const up = process.uptime();
      const h = Math.floor(up / 3600), m = Math.floor((up % 3600) / 60);
      const mem = process.memoryUsage();
      let groupCount = 'n/a';
      try { groupCount = Object.keys(await ctx.sock.groupFetchAllParticipating()).length; } catch {}
      return `📊 *Bot stats*\n⏱️ Uptime: ${h}h ${m}m\n💾 RAM: ${(mem.rss / 1024 / 1024).toFixed(0)}MB\n👥 Groups: ${groupCount}\n🧵 Node: ${process.version}`;
    },
  },
  {
    re: /^model\s*(\S+)?$/i, owner: true,
    fn: async (a, ctx) => {
      const { getActiveProvider, setActiveProvider, listProviders } = require('../ai/client');
      if (!a[1]) {
        const cur = getActiveProvider();
        const list = listProviders().map((p) => `${p.name === cur.name ? '➡️' : '•'} ${p.name} — ${p.label} (${p.model})${p.hasKey ? '' : ' [no API key set]'}`).join('\n');
        return `🤖 *Active model:* ${cur.name} (${cur.model})\n\n*Available:*\n${list}\n\nSwitch with: model <name>`;
      }
      const res = setActiveProvider(a[1].toLowerCase());
      if (!res.ok) return `❌ ${res.error}`;
      return `✅ Switched to provider "${res.provider}". Takes effect on the next message.`;
    },
  },
  {
    re: /^addcmd\s+"?([^"\n]+?)"?\s*=\s*([\s\S]+)$/i, owner: true,
    fn: async (a, ctx) => {
      const res = require('../features/customCommands').add(a[1], a[2]);
      if (!res.ok) return `❌ ${res.error}`;
      return `✅ Custom command added: "${res.trigger}" → (your response)`;
    },
  },
  {
    re: /^delcmd\s+"?([^"\n]+?)"?\s*$/i, owner: true,
    fn: async (a, ctx) => {
      const res = require('../features/customCommands').remove(a[1]);
      if (!res.ok) return `❌ ${res.error}`;
      return `✅ Removed custom command "${a[1].trim().toLowerCase()}".`;
    },
  },
  {
    re: /^listcmd(s)?$/i, owner: true,
    fn: async (a, ctx) => {
      const triggers = require('../features/customCommands').list();
      if (!triggers.length) return '📭 No custom commands set yet. Add one with: addcmd "trigger" = response text';
      return `📋 *Custom commands* (${triggers.length}):\n${triggers.map((t) => `• ${t}`).join('\n')}`;
    },
  },
  {
    re: /^starboard\s*(on|off)?$/i, admin: true,
    fn: async (a, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const starboard = require('../features/starboard');
      if (!a[1]) {
        const s = starboard.getSettings(ctx.chatId);
        return `⭐ Starboard is ${s.enabled ? 'ON' : 'OFF'}.\nEmoji: ${s.emoji} | Threshold: ${s.threshold}${s.targetChatId ? `\nPosting to a separate chat (set).` : '\nPosting in this same group.'}`;
      }
      starboard.updateSettings(ctx.chatId, { enabled: a[1].toLowerCase() === 'on' });
      return `⭐ Starboard ${a[1].toLowerCase() === 'on' ? 'enabled' : 'disabled'} for this group.`;
    },
  },
  {
    re: /^starboard\s+emoji\s+(\S+)$/i, admin: true,
    fn: async (a, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      require('../features/starboard').updateSettings(ctx.chatId, { emoji: a[1] });
      return `⭐ Starboard emoji set to ${a[1]}.`;
    },
  },
  {
    re: /^starboard\s+threshold\s+(\d+)$/i, admin: true,
    fn: async (a, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const n = Math.max(1, parseInt(a[1], 10));
      require('../features/starboard').updateSettings(ctx.chatId, { threshold: n });
      return `⭐ Starboard threshold set to ${n} reactions.`;
    },
  },
  {
    re: /^leaderboard\s+schedule\s+(daily|weekly|off)(?:\s+(level|economy|cards))?$/i, admin: true,
    fn: async (a, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      const scheduledLeaderboard = require('../features/scheduledLeaderboard');
      const freq = a[1].toLowerCase();
      if (freq === 'off') {
        scheduledLeaderboard.updateSettings(ctx.chatId, { enabled: false });
        return '📅 Scheduled leaderboard posts turned off for this group.';
      }
      const kind = (a[2] || 'level').toLowerCase();
      scheduledLeaderboard.updateSettings(ctx.chatId, { enabled: true, frequency: freq, kind });
      return `📅 Will post the ${kind} leaderboard ${freq} in this group.`;
    },
  },
  {
    re: /^maintenance\s*(on|off)?(?:\s+(.+))?$/i, owner: true,
    fn: async (a, ctx) => {
      const next = (a[1] || 'on').toLowerCase() === 'on';
      const msg = a[2] || 'The bot is down for maintenance — back shortly.';
      moderation.updateSettings('__global__', { maintenance: next, maintenanceMsg: msg });
      return next ? `🛠️ Maintenance mode ON. Non-owners will see: "${msg}"` : '✅ Maintenance mode OFF.';
    },
  },
  {
    re: /^setprefix\s+(\S+)$/i, owner: true,
    fn: async (a, ctx) => {
      const p = a[1];
      moderation.updateSettings('__global__', { prefix: p });
      return `✅ Command prefix set to "${p}". (Applies to explicit prefix commands, not tag-triggered chat.)`;
    },
  },
  {
    re: /^reload$/i, owner: true,
    fn: async (a, ctx) => {
      try {
        delete require.cache[require.resolve('../config')];
        require('../config');
        return '♻️ Config reloaded from disk. (Code changes still need a restart.)';
      } catch (e) { return `❌ Reload failed: ${e.message}`; }
    },
  },
  {
    re: /^(listgroups|listgc|mygroups)$/i, owner: true,
    fn: async (a, ctx) => {
      try {
        const groups = await ctx.sock.groupFetchAllParticipating();
        const list = Object.values(groups);
        if (!list.length) return '📭 Not in any groups.';
        return `👥 *In ${list.length} groups:*\n` + list.slice(0, 40).map((g) => `• ${g.subject} (${g.participants?.length || 0} members)`).join('\n');
      } catch (e) { return `❌ Could not list groups: ${e.message}`; }
    },
  },
  {
    re: /^vote\s+(.+)/i,
    fn: async (a, ctx) => {
      const topic = a[1].trim();
      const poll = new Collection(`poll_${ctx.chatId.replace(/[^a-z0-9]/gi, '_')}_${Date.now()}`, { yes: 0, no: 0, topic, voters: {}, open: true, id: Date.now() });
      await ctx.sock.sendMessage(ctx.chatId, { poll: { name: `🗳 ${topic}`, values: ['Yes', 'No'] } });
      global._polls = global._polls || {};
      global._polls[pollKey(ctx.chatId)] = poll;
      return null;
    },
  },
  {
    re: /^habit\s+(.+)/i,
    fn: async (a, ctx) => {
      const name = a[1].trim();
      const habits = habitStore.get(numFromJid(ctx.senderJid), {});
      const today = new Date().toISOString().slice(0, 10);
      habits[name] = habits[name] || { streak: 0, last: null, days: [] };
      if (habits[name].last === today) return `✅ "${name}" already checked in today. Streak: ${habits[name].streak} days`;
      if (habits[name].last && new Date(habits[name].last).getTime() === new Date(today).getTime() - 86400000) {
        habits[name].streak++;
      } else {
        habits[name].streak = 1;
      }
      habits[name].last = today;
      habits[name].days.push(today);
      habitStore.set(numFromJid(ctx.senderJid), habits);
      return `🔥 "${name}" checked in! Streak: ${habits[name].streak} day${habits[name].streak > 1 ? 's' : ''} 🔥`;
    },
  },
  {
    re: /^habits$/i,
    fn: async (a, ctx) => {
      const habits = habitStore.get(numFromJid(ctx.senderJid), {});
      const entries = Object.entries(habits);
      if (!entries.length) return 'No habits tracked yet. Try "habit <name>".';
      return '🔥 *Your habits:*\n' + entries.map(([n, h]) => `• ${n}: ${h.streak} day streak`).join('\n');
    },
  },
  {
    re: /^gist\s+(.+)/i,
    fn: async (a, ctx) => {
      const content = a[1].trim();
      try {
        const out = path.join(os.tmpdir(), 'gist_note.txt');
        fs.writeFileSync(out, content);
        const { execFileP } = require('../utils/exec');
        const res = await execFileP('curl', ['-s', '-F', `file=@${out}`, 'https://tmpfiles.org/api/v1/upload']);
        fs.unlink(out, () => {});
        const j = JSON.parse(res.stdout);
        if (j.data?.url) return `🔗 Saved: ${j.data.url.replace('tmpfiles.org/', 'tmpfiles.org/dl/')}`;
        return '❌ Could not upload note.';
      } catch { return '❌ Could not create gist.'; }
    },
  },
  {
    re: /^mute-user\s+(.+)/i, admin: true,
    fn: async (a, ctx) => {
      const parts = a[1].trim().split(/\s+/);
      const target = (parts[0].match(/\d+/) || [''])[0];
      const timeStr = parts.slice(1).join(' ');
      let minutes = 10;
      const tm = timeStr.match(/(\d+)\s*(m|min|h|hr|s|sec)/i);
      if (tm) {
        const n = parseInt(tm[1], 10);
        const u = (tm[2] || 'm').toLowerCase();
        minutes = u === 'h' || u === 'hr' ? n * 60 : u === 's' ? n / 60 : n;
      }
      if (!target) return '❌ Usage: mute-user <@phone> [duration e.g. 10m / 1h]';
      const muteStore = new Collection('timed_mutes', {});
      const until = Date.now() + minutes * 60000;
      muteStore.set(target, until);
      return `🔇 Muted ${target} for ${minutes} min (until ${new Date(until).toLocaleTimeString()}).`;
    },
  },
  {
    re: /^remind\s+(?:me\s+)?at\s+(.+)/i,
    fn: async (a, ctx) => {
      const when = a[1].trim();
      return '⏰ Use "remind <time> <message>" — or I can set it if you give me "remind me to <task> in <n> <unit>".';
    },
  },
  {
    re: /^test$/i, owner: true,
    fn: async (a, ctx) => {
      const checks = [];
      const ok = (name) => checks.push(`✅ ${name}`);
      const fail = (name, err) => checks.push(`❌ ${name}: ${err && err.message || err}`);
      // 1. syntax-check all source files
      try {
        const { execFileP } = require('../utils/exec');
        await execFileP('sh', ['-c', 'cd ' + path.join(__dirname, '..', '..') + ' && for f in $(find src -name "*.js"); do node --check "$f" || exit 1; done']);
        ok('All JS syntax clean');
      } catch (e) { fail('JS syntax', e); }
      // 2. economy
      try { economy.getBalance('0'); ok('economy module'); } catch (e) { fail('economy', e); }
      // 3. games load
      try { const g = require('./games'); g.current('x@g.us'); ok('games module'); } catch (e) { fail('games', e); }
      // 4. core deps
      try { require('../core/memory'); ok('memory'); } catch (e) { fail('memory', e); }
      // 5. Agnes key configured
      try { const c = require('../config'); if (c.ai && (c.ai.apiKey || (c.ai.apiKeys && c.ai.apiKeys.length))) ok('AI key present'); else fail('AI key', 'missing'); } catch (e) { fail('config', e); }
      return `🧪 *Self-test*\n${checks.join('\n')}\n\n${checks.some((c) => c.startsWith('❌')) ? '⚠️ Some checks failed.' : '✅ All good.'}`;
    },
  },
  {
    re: /^(search|google)\s+(.+)/i,
    fn: async (a, ctx) => {
      const q = a[2].trim();
      const res = await websearch2.searchBest(q, 5);
      if (!res.length) return `❌ No results for "${q}".`;
      return `🔍 *Results for: ${q}*\n` + res.map((r, i) => `${i + 1}. *${r.title}*\n${r.snippet}\n${r.url}`).join('\n\n');
    },
  },
  {
    re: /^(open|fetch|readlink|get)\s+(https?:\/\/\S+|www\.\S+)/i,
    fn: async (a, ctx) => {
      let url = a[2];
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      const res = await websearch2.fetchContent(url);
      if (!res.ok) return `❌ ${res.error}`;
      return `🌐 *${url}*\n\n${res.content || '(no readable content)'}`;
    },
  },
  {
    re: /^(tempmail|temp-mail|genmail)\s*$/i,
    fn: async (a, ctx) => {
      const r = await scrapers.createTempMail();
      if (!r.ok) return `❌ ${r.error}`;
      return `📧 *Temp mail:* ${r.email}\n${r.password ? `Pass: ${r.password}\n` : ''}Use "mailinbox <email>" to check messages.`;
    },
  },
  {
    re: /^mailinbox\s+(\S+)/i,
    fn: async (a, ctx) => {
      const r = await scrapers.getTempMailMessages(a[1]);
      if (!r.ok) return `❌ ${r.error}`;
      if (!r.messages.length) return `📭 No messages for ${a[1]} yet.`;
      return `📥 *Inbox (${a[1]}):*\n` + r.messages.slice(0, 5).map((m) => `• ${m.from}: ${m.subject || '(no subject)'}`).join('\n');
    },
  },
  {
    re: /^(roast|roastgithub|githubroast)\s+([\w-]+)/i,
    fn: async (a, ctx) => {
      const r = await scrapers.gitRoast(a[2]);
      if (!r.ok) return `❌ ${r.error}`;
      return `🔥 *Roasting ${a[2]}:*\n${r.roast || r.raw || '(no roast text)'}`;
    },
  },
  {
    re: /^weather\s+(.+)/i,
    fn: async (a, ctx) => {
      const city = a[1].trim();
      const r = await httpJson(`https://wttr.in/${encodeURIComponent(city)}?format=j1`);
      if (!r || !r.current_condition) return `❌ No weather for ${city}.`;
      const c = r.current_condition[0];
      const temp = c.temp_C;
      const desc = c.weatherDesc?.[0]?.value || 'N/A';
      const hum = c.humidity;
      return `🌤 *${city}*\n🌡 ${temp}°C · ${desc}\n💧 Humidity: ${hum}%\n📍 ${r.nearest_area?.[0]?.areaName?.[0]?.value || city}`;
    },
  },
  {
    re: /^translate\s+(.+)/i,
    fn: async (a, ctx) => {
      const text = a[1].trim();
      try {
        const src = text.match(/^([a-z]{2})\s+(.+)/i);
        const q = src ? src[2] : text;
        const tl = src ? src[1].toLowerCase() : 'en';
        const r = await httpJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=${tl === 'en' ? 'en|en' : 'en|' + tl}`);
        const out = r?.responseData?.translatedText;
        return out && !/QUERY LENGTH/i.test(out) ? `🌐 *${tl}:* ${out}` : `❌ Could not translate.`;
      } catch { return '❌ Translation failed.'; }
    },
  },
  {
    re: /^wiki\s+(.+)/i,
    fn: async (a, ctx) => {
      const q = a[1].trim();
      const r = await httpJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(q.replace(/ /g, '_'))}`);
      if (r && r.title && r.extract) return `📖 *${r.title}*\n${r.extract.slice(0, 1000)}\n\n${r.content_urls?.desktop?.page || ''}`;
      return `❌ No wiki article found for "${q}".`;
    },
  },
  {
    re: /^lyrics\s+(.+)/i,
    fn: async (a, ctx) => {
      const q = a[1].trim();
      const r = await httpJson(`https://api.lyrics.ovh/v1/${q.split(' - ')[0] || q}/${q.split(' - ')[1] || q}`);
      if (r && r.lyrics) return `🎵 *${q}*\n\n${r.lyrics.slice(0, 1000)}`;
      return `❌ No lyrics found for "${q}". Try "lyrics artist - song".`;
    },
  },
  {
    re: /^invite$/i, admin: true,
    fn: async (a, ctx) => {
      if (!isGroupJid(ctx.chatId)) return 'Only works in a group.';
      try {
        const code = await ctx.sock.groupInviteCode(ctx.chatId);
        return `🔗 Group invite: https://chat.whatsapp.com/${code}`;
      } catch { return '❌ Could not fetch invite (need admin).'; }
    },
  },
  {
    re: /^(whois|lookup|numlookup|osint)\s+@?(\d+)/i,
    fn: async (a, ctx) => {
      const n = a[2].replace(/\D/g, '');
      // if no number in text, fall back to the first tagged user
      const targetNum = n || (ctx.mentions && ctx.mentions.length && osint.cleanNum(ctx.mentions[0]));
      if (!targetNum) return '❌ Tag a person or give a number: whois <number>.';
      const d = await osint.numberDetails(targetNum);
      if (!d.ok) return `❌ ${d.error}`;
      // try the live WhatsApp check too
      let wa = '';
      try {
        const c = await osint.whatsappCheck(ctx.sock, targetNum);
        wa = `\n📱 WhatsApp: ${c.active === true ? 'ACTIVE' : c.active === false ? 'INACTIVE/BANNED' : 'Unknown'}`;
      } catch {}
      return `🕵️ *Number info: ${d.number}*\n🌍 Country: ${d.country}\n🏢 Carrier: ${d.carrier}${wa}\nℹ️ ${d.note}`;
    },
  },
  {
    re: /^(check|active|bancheck)\s+@?(\d+)/i,
    fn: async (a, ctx) => {
      const n = a[2].replace(/\D/g, '');
      const targetNum = n || (ctx.mentions && ctx.mentions.length && osint.cleanNum(ctx.mentions[0]));
      if (!targetNum) return '❌ Tag a person or give a number: check <number>.';
      const c = await osint.whatsappCheck(ctx.sock, targetNum);
      if (c.active === true) return `✅ ${targetNum} is ACTIVE on WhatsApp.`;
      if (c.active === false) return `🚫 ${targetNum} is NOT active — number is banned or unregistered.\n${c.reason}`;
      return `❓ Could not confirm ${targetNum} (${c.reason || 'unknown'}). It may be a hidden/private profile or the number isn't reachable.`;
    },
  },
  {
    re: /^device\s+@?(\d+)/i,
    fn: async (a, ctx) => {
      const n = a[2].replace(/\D/g, '');
      const d = await osint.deviceInfo(ctx.sock, n);
      let out = `📱 *Device info: ${n}*\n🖥 Device: ${d.device}\n📡 Platform: ${d.platform}\n🟢 Online: ${d.online}`;
      if (d.lastSeen) out += `\n⏰ Last seen: ${d.lastSeen}`;
      out += `\n\n(Device/platform detail is limited unless the user has been active with the bot.)`;
      return out;
    },
  },
  {
    re: /^(ip|iplookup|ipinfo)\s+([\d.:a-fA-F]+)/i,
    fn: async (a, ctx) => {
      if (!badmodeEnabled()) return '🔒 Enable "badmode on" first (owner).';
      const r = await osint.ipLookup(a[2]);
      if (!r.ok) return `❌ ${r.error}`;
      return `🌐 *IP: ${r.ip}*\n📍 ${r.city}, ${r.region}, ${r.country}\n🏢 ISP: ${r.isp || 'N/A'}\n🧾 Org: ${r.org || 'N/A'}\n🕐 Timezone: ${r.timezone || 'N/A'}\n🗺 ${r.lat}, ${r.lng}`;
    },
  },
  {
    re: /^stalk\s+@?(\d+)/i,
    fn: async (a, ctx) => {
      if (!badmodeEnabled()) return '🔒 Enable "badmode on" first (owner).';
      const n = a[2].replace(/\D/g, '') || (ctx.mentions && ctx.mentions.length && osint.cleanNum(ctx.mentions[0]));
      if (!n) return '❌ Give a number or tag someone: stalk <num>.';
      const r = await osint.stalk(ctx.sock, n);
      let out = `🕵️ *Stalk: ${r.number}*\n📸 Picture: ${r.picture ? 'yes' : 'hidden/none'}\n💬 Status: ${r.status || '(none set)'}\n🟢 Presence: ${r.presence || 'unknown'}`;
      if (r.lastSeen) out += `\n⏰ Last seen: ${r.lastSeen}`;
      if (r.picture) out += `\n\n${r.picture}`;
      return out;
    },
  },
  {
    re: /^(track|trackphone|locate)\s+@?(\d+)/i,
    fn: async (a, ctx) => {
      if (!badmodeEnabled()) return '🔒 Enable "badmode on" first (owner).';
      const n = a[2].replace(/\D/g, '') || (ctx.mentions && ctx.mentions.length && osint.cleanNum(ctx.mentions[0]));
      if (!n) return '❌ Give a number or tag someone.';
      const r = await osint.trackNumber(n);
      if (!r.ok) return `❌ Could not trace ${n}.`;
      return `📍 *Trace: ${r.number}*\n🌍 Registered country: ${r.country}\n${r.note}`;
    },
  },
  {
    re: /^pfp\s+@?(\d+)/i,
    fn: async (a, ctx) => {
      const n = a[2].replace(/\D/g, '') || (ctx.mentions && ctx.mentions.length && osint.cleanNum(ctx.mentions[0]));
      if (!n) return '❌ Give a number or tag someone.';
      const r = await osint.stalk(ctx.sock, n);
      if (r.picture) {
        await ctx.sock.sendMessage(ctx.chatId, { image: { url: r.picture }, caption: `📸 Profile picture of ${r.number}` });
        return null;
      }
      return `📸 No profile picture available for ${n} (hidden or unset).`;
    },
  },
  {
    re: /^screenshot\s+(https?:\/\/\S+)/i,
    fn: async (a, ctx) => {
      const url = a[1];
      try {
        await ctx.sock.sendMessage(ctx.chatId, { image: { url: `https://image.thum.io/get/width/600/crop/800/${encodeURIComponent(url)}` }, caption: `📷 Screenshot of ${url}` });
        return null;
      } catch { return '❌ Could not screenshot that site.'; }
    },
  },
  {
    re: /^(design|extractdesign|designextract)\s+(https?:\/\/\S+)/i,
    fn: async (a, ctx) => {
      await ctx.sock.sendMessage(ctx.chatId, { text: `🎨 Extracting design from ${a[2]}...` });
      const r = await scrapers.extractDesign(a[2]);
      if (!r.ok) return `❌ ${r.error}`;
      const res = r.result || {};
      const colors = res.colors || res.palette || res.colorPalette || [];
      const fonts = res.fonts || res.typography || [];
      let out = `🎨 *Design for ${a[2]}:*\n`;
      if (Array.isArray(colors)) out += `\n*Colors:*\n${colors.slice(0, 10).map((c) => (typeof c === 'string' ? `• ${c}` : `• ${c.hex || c.color || JSON.stringify(c)}`)).join('\n')}`;
      if (Array.isArray(fonts)) out += `\n\n*Fonts:*\n${fonts.slice(0, 10).map((f) => (typeof f === 'string' ? `• ${f}` : `• ${f.family || f.name || JSON.stringify(f)}`)).join('\n')}`;
      return out || `🎨 Design extracted (${JSON.stringify(res).slice(0, 800)})`;
    },
  },
  {
    re: /^anime\s+(.+)/i,
    fn: async (a, ctx) => {
      const q = a[1].trim();
      const r = await httpJson(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=3`);
      const d = r && r.data;
      if (!d || !d.length) return `❌ No anime found for "${q}".`;
      return `🎌 *Anime results for ${q}:*\n` + d.slice(0, 3).map((an, i) => `${i + 1}. *${an.title}*\n📅 ${an.year || 'N/A'} · ⭐ ${an.score || 'N/A'}/10\n${an.synopsis ? an.synopsis.slice(0, 120) + '...' : ''}`).join('\n\n');
    },
  },
  {
    re: /^(animechar|anime-char|randomchar|animecharacter)\s*$/i,
    fn: async (a, ctx) => {
      const chars = [
        ['Rin', 'Ice queen', 'cool, reserved, secretly caring', 'ice blue hair, piercing eyes'],
        ['Kai', 'Blazing striker', 'hot-headed, loyal, impulsive', 'crimson hair, sharp fang'],
        ['Sora', 'Sky knight', 'dreamy, brave, soft-spoken', 'silver hair, gentle smile'],
        ['Yuki', 'Silent shadow', 'mysterious, precise, brooding', 'jet-black hair, scar over eye'],
        ['Aya', 'Thunder mage', 'playful, electric, energetic', 'golden hair, bright grin'],
        ['Ren', 'Beast tamer', 'wild, strong, protective', 'amber eyes, wolf companion'],
      ];
      const c = chars[Math.floor(Math.random() * chars.length)];
      // try to fetch a waifu image to go with it
      try {
        await ctx.sock.sendMessage(ctx.chatId, { image: { url: `https://api.waifu.pics/sfw/waifu` }, caption: `🎌 *${c[0]} — ${c[1]}*\n\n🧬 Personality: ${c[2]}\n✨ Looks: ${c[3]}` });
        return null;
      } catch {
        return `🎌 *${c[0]} — ${c[1]}*\n\n🧬 Personality: ${c[2]}\n✨ Looks: ${c[3]}`;
      }
    },
  },
  {
    re: /^(waifu|animegirl)\s*$/i,
    fn: async (a, ctx) => {
      try {
        await ctx.sock.sendMessage(ctx.chatId, { image: { url: 'https://api.waifu.pics/sfw/waifu' }, caption: '🎀 Here you go!' });
        return null;
      } catch { return '❌ Could not fetch waifu image.'; }
    },
  },
  {
    re: /^movie\s+(.+)/i,
    fn: async (a, ctx) => {
      const q = a[1].trim();
      const r = await httpJson(`https://api.popcat.xyz/imdb?q=${encodeURIComponent(q)}`);
      if (r && r.title) return `🎬 *${r.title}* (${r.year || 'N/A'})\n⭐ ${r.rating || 'N/A'}/10\n⏱ ${r.runtime || 'N/A'}\n🎭 ${r.genres || ''}\n📖 ${(r.plot || '').slice(0, 200)}\n\n${r.poster || ''}`;
      return `❌ No movie found for "${q}".`;
    },
  },
  {
    re: /^(b64|base64)\s+(encode|decode)\s+(.+)/i,
    fn: async (a, ctx) => {
      const mode = a[2].toLowerCase();
      const data = a[3];
      try {
        return mode === 'encode'
          ? `🔐 *Encoded:* ${Buffer.from(data).toString('base64')}`
          : `🔓 *Decoded:* ${Buffer.from(data, 'base64').toString('utf8')}`;
      } catch { return '❌ Could not process.'; }
    },
  },
  {
    re: /^figlet\s+(.+)/i,
    fn: async (a, ctx) => {
      const text = a[1].trim().toUpperCase();
      const font = { A: '█▀█', B: '▄▀█', C: '█▄█', D: '█▀▄', E: '█▀█', F: '█▀▄' };
      const line1 = text.split('').map((c) => font[c] || '░░░').join(' ');
      return `🎨 *ASCII:*\n\`\`\`${text}\`\`\`\n${line1}`;
    },
  },
  {
    re: /^hashtags\s+(.+)/i,
    fn: async (a, ctx) => {
      const words = a[1].trim().split(/\s+/);
      const tags = words.map((w) => '#' + w.replace(/[^a-zA-Z0-9]/g, '')).join(' ');
      return `🏷 *Hashtags:*\n${tags}\n\nAlso: #${words[0] || ''} #viral #foryou #trending`;
    },
  },
  {
    re: /^(tiktok|tt|tik)\s+(https?:\/\/\S+)/i,
    fn: async (a, ctx) => {
      const url = a[2];
      await ctx.sock.sendMessage(ctx.chatId, { text: '⬇️ Fetching TikTok...' });
      try {
        const r = await new Promise((resolve) => {
          https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
            const loc = res.headers.location;
            let d = '';
            res.on('data', (c) => (d += c));
            res.on('end', () => resolve({ loc, d }));
          }).on('error', () => resolve({}));
        });
        return `🎵 Found TikTok — download URL resolving may need extra headers. Best via /dl aio downloader command.`;
      } catch { return '❌ Could not fetch TikTok.'; }
    },
  },
  {
    re: /^emoji(?:mix)?\s+(\S+)\s*(\S*)/i,
    fn: async (a, ctx) => {
      const e1 = a[1], e2 = a[2];
      if (!e2) return '❌ Usage: emojimix 😀 😂';
      const r = await httpJson(`https://emojimix-api.justcal.me/${encodeURIComponent(e1)}/${encodeURIComponent(e2)}`);
      if (r) { await ctx.sock.sendMessage(ctx.chatId, { image: { url: r.url || r }, caption: `${e1} + ${e2}` }); return null; }
      return '❌ Could not mix those emojis.';
    },
  },
];

// ---------- remember-trigger check (runs on every message) ----------
function checkTrigger(chatId, text) {
  const lower = (text || '').toLowerCase();
  for (const [k, v] of Object.entries(triggers.all())) {
    const [c, word] = k.split(':');
    if (c === numFromJid(chatId) && lower.includes(word)) return v;
  }
  return null;
}

// ---------- main route ----------
async function route(sock, jid, senderJid, text, mentions = []) {
  const t = (text || '').trim();

  // remember-trigger auto-replies (anyone can trigger, admin sets)
  const trig = checkTrigger(jid, t);
  if (trig) return { handled: true, text: trig };

  const owner = roles.isOwner(senderJid);
  for (const cmd of COMMANDS) {
    if (!cmd.re.test(t)) continue;
    const args = t.match(cmd.re);
    if (cmd.owner && !owner) return { handled: true, text: '👑 Owner only.' };
    if (cmd.admin) {
      const isAdmin = roles.isSudo(senderJid) || (isGroupJid(jid) && ctxGroupAdmin(sock, jid, senderJid));
      if (!isAdmin) return { handled: true, text: '🔒 Admin only.' };
    }
    const ctx = { sock, chatId: jid, senderJid, mentions };
    const res = await cmd.fn(args, ctx);
    if (res === null) return { handled: true, text: null };
    return { handled: true, text: res };
  }
  return { handled: false };
}

// helper: check group admin via group metadata
async function ctxGroupAdmin(sock, jid, senderJid) {
  try {
    const meta = await sock.groupMetadata(jid);
    const num = numFromJid(senderJid);
    const p = (meta.participants || []).find((x) => numFromJid(x.id) === num);
    return !!p && (p.admin === 'admin' || p.admin === 'superadmin');
  } catch { return false; }
}

// ---------- banned-member guard (runs on join) ----------
function isBanned(userJid) { return !!banned.get(numFromJid(userJid), false); }

module.exports = { route, isBanned, dmBlocked, store, warns, banned };
