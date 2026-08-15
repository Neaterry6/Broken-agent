// core/lastBuild.js — remembers the most recently generated file set per chat
// (from build_website / build_project) so a follow-up "push that to GitHub" can
// reuse it without needing the model to repeat every file's content as tool args.
const store = new Map();

function set(chatId, { files, kind, description }) {
  store.set(chatId, { files, kind, description, at: Date.now() });
}

function get(chatId) {
  return store.get(chatId) || null;
}

module.exports = { set, get };
