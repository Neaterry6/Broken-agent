// features/moderation.js — per-group moderation settings + automatic checks.
// These checks run BEFORE the message ever reaches the AI agent, so they are
// instant and deterministic (a bad actor can't talk the LLM out of them).
const { Collection } = require('../db');
const { containsLink, containsGroupInviteLink } = require('../utils/helpers');

const settings = new Collection('group_settings', {});

const DEFAULTS = {
  antilink: false, // delete any external link from non-admins
  antilinkKick: false, // if true, also immediately kick the sender (skips the warning system) — antilink must be on too
  antigrouplink: true, // delete WhatsApp group-invite links from non-admins (on by default)
  antitag: false, // block mass @mentions (tag-spam) from non-admins
  antitagThreshold: 5, // number of mentions in one message considered "mass tag"
  antigroupmention: false, // delete "mentioned the group in their status" posts from non-admins
  autoAcceptRequests: false, // auto-approve pending group join requests as they come in
  welcome: false,
  welcomeMessage: 'Welcome to the group, {mention}! 👋',
  welcomeCard: false, // if true, generate a visual welcome card image instead of just their profile pic
  goodbye: false,
  goodbyeMessage: 'Goodbye, {name}. 👋',
  warnBeforeKick: true,
  maxWarnings: 3,
  antidelete: false, // recover + repost "deleted for everyone" messages in this chat
  antibadword: false, // delete messages containing group-defined banned words
  badwords: [], // lowercase list of banned words for this group
  antiflood: false, // auto-delete + warn on rapid-fire message flooding
  floodMaxMessages: 5, // max messages allowed within floodWindowSeconds before it's a flood
  floodWindowSeconds: 8,
};

function getSettings(groupId) {
  return { ...DEFAULTS, ...settings.get(groupId, {}) };
}

function updateSettings(groupId, patch) {
  return settings.update(groupId, (cur = {}) => ({ ...DEFAULTS, ...cur, ...patch }));
}

/** Case-insensitive, whole-word match against a group's banned-word list. Returns the matched
 *  word, or null. Regex metacharacters in a banned word are escaped so admins can't accidentally
 *  (or a jailbreak attempt can't deliberately) break the check by adding a malformed "word". */
function containsBadword(text, badwords) {
  if (!badwords || !badwords.length) return null;
  const lower = String(text || '').toLowerCase();
  for (const w of badwords) {
    if (!w) continue;
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) return w;
  }
  return null;
}

/** Returns a violation reason string, or null if the message is fine. */
function checkMessage(groupId, text, mentionCount = 0) {
  const s = getSettings(groupId);
  if (s.antigrouplink && containsGroupInviteLink(text)) return 'group-invite link';
  if (s.antilink && containsLink(text)) return 'external link';
  if (s.antitag && mentionCount >= s.antitagThreshold) return 'mass tagging';
  if (s.antibadword && containsBadword(text, s.badwords)) return 'banned word';
  return null;
}

// --- flood tracking (in-memory only, by design — a burst of timestamps doesn't need to
// survive a restart, and persisting it would mean disk writes on every single message) ---
const floodMap = new Map(); // `${groupId}:${userId}` -> timestamps[]

/** Registers this message's timestamp and returns true if the sender is now over the
 *  configured rate limit for this group. */
function checkFlood(groupId, userId, settings) {
  const key = `${groupId}:${userId}`;
  const now = Date.now();
  const windowMs = (settings.floodWindowSeconds || 8) * 1000;
  const arr = (floodMap.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  floodMap.set(key, arr);
  return arr.length > (settings.floodMaxMessages || 5);
}

function clearFlood(groupId, userId) {
  floodMap.delete(`${groupId}:${userId}`);
}

// --- warning tracking (used before auto-kick, if warnBeforeKick is on) ---
const warnings = new Collection('group_warnings', {});

function addWarning(groupId, userId) {
  const key = `${groupId}:${userId}`;
  const count = warnings.update(key, (c = 0) => c + 1);
  return count;
}

function clearWarnings(groupId, userId) {
  warnings.delete(`${groupId}:${userId}`);
}

function getWarnings(groupId, userId) {
  return warnings.get(`${groupId}:${userId}`, 0);
}

module.exports = { getSettings, updateSettings, checkMessage, addWarning, clearWarnings, getWarnings, checkFlood, clearFlood, containsBadword, DEFAULTS };
