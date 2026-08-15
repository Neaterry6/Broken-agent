// autoreply.js — auto-reply when someone replies to the bot's messages
const logger = require('../logger');
const { numFromJid } = require('../utils/helpers');

const botMessageKeys = new Set(); // Track bot's message IDs

function addBotMessage(msgKey) {
  if (msgKey?.id) {
    botMessageKeys.add(msgKey.id);
    // Keep set from growing infinitely (max 10k messages)
    if (botMessageKeys.size > 10000) {
      const arr = Array.from(botMessageKeys);
      arr.slice(0, 5000).forEach(k => botMessageKeys.delete(k));
    }
  }
}

function isBotMessageReplied(msg) {
  const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
  if (!contextInfo?.quotedMessage) return false;
  
  const quotedId = contextInfo.stanzaId;
  return botMessageKeys.has(quotedId);
}

function clearOldMessages() {
  // Periodically clear old messages to prevent memory issues
  if (botMessageKeys.size > 5000) {
    const arr = Array.from(botMessageKeys);
    arr.slice(0, 2500).forEach(k => botMessageKeys.delete(k));
  }
}

setInterval(clearOldMessages, 3600000); // Clear every hour

module.exports = {
  addBotMessage,
  isBotMessageReplied,
  clearOldMessages,
};
