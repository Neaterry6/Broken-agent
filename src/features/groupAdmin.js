// features/groupAdmin.js — thin wrappers around Baileys group-management calls.
// Every function assumes permission has ALREADY been checked by the caller.
const { numFromJid } = require('../utils/helpers');

async function kick(sock, groupId, userJid) {
  await sock.groupParticipantsUpdate(groupId, [userJid], 'remove');
}

async function add(sock, groupId, userJid) {
  // Baileys returns per-participant status codes (e.g. 403 if that user's privacy
  // settings block being added directly, 408 if invalid). Surface that instead of
  // just assuming success.
  const res = await sock.groupParticipantsUpdate(groupId, [userJid], 'add');
  const entry = Array.isArray(res) ? res[0] : res;
  return { ok: !entry || entry.status === '200' || entry.status === 200, status: entry?.status };
}

async function promote(sock, groupId, userJid) {
  await sock.groupParticipantsUpdate(groupId, [userJid], 'promote');
}

async function demote(sock, groupId, userJid) {
  await sock.groupParticipantsUpdate(groupId, [userJid], 'demote');
}

/** Mute = only admins can send messages. Unmute = everyone can. */
async function setMuted(sock, groupId, muted) {
  await sock.groupSettingUpdate(groupId, muted ? 'announcement' : 'not_announcement');
}

/** Lock = only admins can edit group info (name/icon/description). */
async function setInfoLocked(sock, groupId, locked) {
  await sock.groupSettingUpdate(groupId, locked ? 'locked' : 'unlocked');
}

async function setSubject(sock, groupId, subject) {
  await sock.groupUpdateSubject(groupId, subject);
}

async function setDescription(sock, groupId, description) {
  await sock.groupUpdateDescription(groupId, description);
}

async function getMetadata(sock, groupId) {
  return sock.groupMetadata(groupId);
}

async function leaveGroup(sock, groupId) {
  await sock.groupLeave(groupId);
}

async function tagAllMentions(sock, groupId) {
  const meta = await getMetadata(sock, groupId);
  const ids = (meta.participants || []).map((p) => p.id);
  return ids;
}

/** Convert a phone number (digits, with country code) into a mention JID. */
function mentionJid(number) {
  return `${String(number).replace(/\D/g, '')}@s.whatsapp.net`;
}

/** Resolve a member's JID in a group from a phone number (or return the jid directly). */
async function memberJid(sock, groupId, numberOrJid) {
  if (String(numberOrJid).includes('@')) return numberOrJid;
  const num = String(numberOrJid).replace(/\D/g, '');
  const meta = await getMetadata(sock, groupId);
  const p = (meta.participants || []).find((x) => numFromJid(x.id) === num);
  return p ? p.id : `${num}@s.whatsapp.net`;
}

/** Requires the group's "Approve New Members" setting to be on, and the bot to be admin. */
async function listPendingRequests(sock, groupId) {
  if (typeof sock.groupRequestParticipantsList !== 'function') {
    throw new Error('This WhatsApp connection does not support group join requests.');
  }
  const list = await sock.groupRequestParticipantsList(groupId);
  return (list || []).map((p) => p.jid || p.id).filter(Boolean);
}

async function acceptAllPendingRequests(sock, groupId) {
  const jids = await listPendingRequests(sock, groupId);
  if (!jids.length) return { accepted: 0, jids: [] };
  await sock.groupRequestParticipantsUpdate(groupId, jids, 'approve');
  return { accepted: jids.length, jids };
}

async function rejectAllPendingRequests(sock, groupId) {
  const jids = await listPendingRequests(sock, groupId);
  if (!jids.length) return { rejected: 0, jids: [] };
  await sock.groupRequestParticipantsUpdate(groupId, jids, 'reject');
  return { rejected: jids.length, jids };
}

module.exports = {
  kick,
  add,
  promote,
  demote,
  setMuted,
  setInfoLocked,
  setSubject,
  setDescription,
  getMetadata,
  leaveGroup,
  tagAllMentions,
  mentionJid,
  memberJid,
  listPendingRequests,
  acceptAllPendingRequests,
  rejectAllPendingRequests,
  numFromJid,
};
