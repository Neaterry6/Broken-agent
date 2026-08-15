// core/memory.js — a rolling window of recent turns per chat.
// Keeps a generous conversation history (40 turns) and persists to disk so context
// survives restarts. Also maintains user profiles by phone number.
const { Collection } = require('../db');

const MAX_TURNS = 40;
const MAX_USER_CONTEXT = 100; // Keep more context per user
const historyStore = new Collection('chat_history', {}); // persisted chat history
const userProfileStore = new Collection('user_profiles', {}); // persisted per-user profiles

const userProfiles = new Map(Object.entries(userProfileStore.all())); // hydrate from disk on boot
const chatContext = new Map(); // Track which chats a user has engaged in (rebuilt below from persisted interactions)

// Rebuild chat membership from the interaction history we just hydrated, so
// getUserChats/getChatUsers work correctly right after a restart too.
for (const [phoneNumber, profile] of userProfiles.entries()) {
  const key = `${phoneNumber}:chats`;
  const chats = chatContext.get(key) || new Set();
  for (const interaction of profile.interactions || []) {
    if (interaction.chatId) chats.add(interaction.chatId);
  }
  if (chats.size) chatContext.set(key, chats);
}

function get(chatId) {
  return historyStore.get(chatId, []) || [];
}

function push(chatId, role, content) {
  const arr = historyStore.get(chatId, []) || [];
  arr.push({ role, content, timestamp: Date.now() });
  while (arr.length > MAX_TURNS) arr.shift();
  historyStore.set(chatId, arr);
}

function clear(chatId) {
  historyStore.delete(chatId);
}

/**
 * Get or create user profile by phone number
 */
function getUserProfile(phoneNumber) {
  if (!userProfiles.has(phoneNumber)) {
    userProfiles.set(phoneNumber, {
      phoneNumber,
      name: '',
      interactions: [],
      lastSeen: Date.now(),
      preferences: {},
    });
  }
  return userProfiles.get(phoneNumber);
}

/**
 * Update user profile with interaction context
 */
function updateUserContext(phoneNumber, chatId, message, role = 'user') {
  const profile = getUserProfile(phoneNumber);
  profile.lastSeen = Date.now();
  
  const interaction = {
    timestamp: Date.now(),
    chatId,
    message: message.slice(0, 100), // Store first 100 chars
    role,
  };
  
  profile.interactions.push(interaction);
  while (profile.interactions.length > MAX_USER_CONTEXT) {
    profile.interactions.shift();
  }
  
  // Track which chats this user has engaged in
  const key = `${phoneNumber}:chats`;
  const chats = chatContext.get(key) || new Set();
  chats.add(chatId);
  chatContext.set(key, chats);
  
  userProfiles.set(phoneNumber, profile);
  userProfileStore.set(phoneNumber, profile); // persist to disk
}

/**
 * Get user's chat history across all conversations
 */
function getUserChats(phoneNumber) {
  const key = `${phoneNumber}:chats`;
  return Array.from(chatContext.get(key) || new Set());
}

/**
 * Get all users in a chat
 */
function getChatUsers(chatId) {
  const users = [];
  for (const [phoneNumber, chats] of chatContext.entries()) {
    if (phoneNumber.includes(':chats') && chats.has(chatId)) {
      users.push(phoneNumber.replace(':chats', ''));
    }
  }
  return users;
}

/**
 * Store user preference/trait
 */
function setUserPreference(phoneNumber, key, value) {
  const profile = getUserProfile(phoneNumber);
  profile.preferences[key] = value;
  userProfiles.set(phoneNumber, profile);
  userProfileStore.set(phoneNumber, profile); // persist to disk
}

/**
 * Get user preference
 */
function getUserPreference(phoneNumber, key) {
  const profile = getUserProfile(phoneNumber);
  return profile.preferences[key];
}

module.exports = { 
  get, 
  push, 
  clear,
  getUserProfile,
  updateUserContext,
  getUserChats,
  getChatUsers,
  setUserPreference,
  getUserPreference,
};
