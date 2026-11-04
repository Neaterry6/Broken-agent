// utils/permissions.js — who is allowed to do what.
const config = require('../config');
const { numFromJid } = require('./helpers');
const roles = require('../features/roles');

function isOwner(senderJid) {
  return roles.isOwner(senderJid);
}

function isSudo(senderJid) {
  return roles.isSudo(senderJid);
}

function isAdmin(senderJid) {
  return roles.isAdmin(senderJid);
}

/** groupMeta is the result of sock.groupMetadata(jid). */
function isGroupAdmin(senderJid, groupMeta) {
  if (!groupMeta) return false;
  const num = numFromJid(senderJid);
  const participant = (groupMeta.participants || []).find((p) => numFromJid(p.id) === num);
  return !!participant && (participant.admin === 'admin' || participant.admin === 'superadmin');
}

function botIsGroupAdmin(botJid, groupMeta) {
  return isGroupAdmin(botJid, groupMeta);
}

function canModerate(senderJid, groupMeta) {
  return isOwner(senderJid) || isGroupAdmin(senderJid, groupMeta);
}

module.exports = { isOwner, isSudo, isAdmin, isGroupAdmin, botIsGroupAdmin, canModerate };
