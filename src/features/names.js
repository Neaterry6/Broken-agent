// features/names.js — capture and remember each user's WhatsApp display name
// (push name) and per-group nickname, persisted to disk so names survive restarts.
//
// WhatsApp has no "username" system like Discord — the closest things are the
// profile/push name (set in WhatsApp settings, visible in DMs) and the group
// participant nickname (set via "@name" inside a group). We track both and let
// the bot address users by whichever is known.
const { Collection } = require('../db');
const { numFromJid } = require('../utils/helpers');

const store = new Collection('user_names', {}); // num -> { pushName, groups: { gid: nick } }

function _num(jidOrNum) { return numFromJid(jidOrNum); }

/** Record the push name from an incoming message. */
function rememberPush(jidOrNum, pushName) {
  const n = _num(jidOrNum);
  const name = (pushName || '').trim();
  if (!name) return;
  const cur = store.get(n, {}) || {};
  if (cur.pushName !== name) {
    cur.pushName = name;
    store.set(n, cur);
  }
  return cur;
}

/** Record a group nickname for a member. */
function rememberGroupNick(jidOrNum, groupId, nick) {
  const n = _num(jidOrNum);
  const g = _num(groupId);
  const nickClean = (nick || '').trim();
  const cur = store.get(n, {}) || {};
  if (!cur.groups) cur.groups = {};
  if (nickClean) cur.groups[g] = nickClean;
  store.set(n, cur);
  return cur;
}

/** Get the best name to call a user: group nickname > push name > number. */
function getName(jidOrNum, groupId) {
  const n = _num(jidOrNum);
  const cur = store.get(n, null);
  if (!cur) return '';
  if (groupId) {
    const g = _num(groupId);
    if (cur.groups && cur.groups[g]) return cur.groups[g];
  }
  return cur.pushName || '';
}

/** Display label for mentioning: @name if known else @number. */
function mentionLabel(jidOrNum, groupId) {
  const name = getName(jidOrNum, groupId);
  const n = _num(jidOrNum);
  return name || n;
}

/**
 * Best-effort "name + real number" label for text like "@Sam (2547xxxxxxx)". WhatsApp's
 * privacy-mode @lid identifiers aren't real phone numbers, so if the jid is a lid, try to
 * resolve the actual number from that group's metadata.participants (populated by
 * sock.groupMetadata()) before falling back to the raw id.
 */
function displayLabel(jidOrNum, groupId, groupMeta) {
  const raw = String(jidOrNum || '');
  const isLid = raw.includes('@lid');
  const name = getName(jidOrNum, groupId);
  let number = _num(jidOrNum);

  if (isLid && groupMeta?.participants) {
    const match = groupMeta.participants.find((p) => p.id === raw || p.lid === raw);
    if (match) {
      if (match.phoneNumber) number = _num(match.phoneNumber);
      else if (match.jid && !String(match.jid).includes('@lid')) number = _num(match.jid);
    }
  }

  return name ? `${name} (${number})` : number;
}

function all() {
  return store.all();
}

module.exports = { rememberPush, rememberGroupNick, getName, mentionLabel, displayLabel, all };
