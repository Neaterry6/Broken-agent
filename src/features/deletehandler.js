// deletehandler.js — delete messages when user replies with "delete"
const logger = require('../logger');

function isDeleteCommand(text) {
  return /^delete$/i.test(text.trim());
}

async function handleDelete(sock, msg, deleteMessage) {
  try {
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
    if (!contextInfo?.quotedMessage || !contextInfo?.stanzaId) {
      return { success: false, message: '❌ Reply to a message with "delete" to remove it.' };
    }

    const targetKey = {
      remoteJid: msg.key.remoteJid,
      id: contextInfo.stanzaId,
      participant: contextInfo.participant,
    };

    await deleteMessage(msg.key.remoteJid, targetKey);
    return { success: true, message: '✅ Message deleted.' };
  } catch (e) {
    logger.warn({ err: e.message }, 'Failed to delete message');
    return { success: false, message: `⚠️ Could not delete message: ${e.message}` };
  }
}

module.exports = {
  isDeleteCommand,
  handleDelete,
};
