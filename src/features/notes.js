// features/notes.js — a personal save/list/delete scratchpad, per user.
const { Collection } = require('../db');
const { numFromJid } = require('../utils/helpers');

const store = new Collection('notes', {});

function save(userJid, text) {
  const key = numFromJid(userJid);
  const list = store.get(key, []);
  const note = { id: `n${Date.now()}${Math.floor(Math.random() * 10000)}`, text: String(text || '').slice(0, 1000), createdAt: Date.now() };
  list.push(note);
  store.set(key, list);
  return note;
}

function list(userJid) {
  return store.get(numFromJid(userJid), []);
}

function remove(userJid, id) {
  const key = numFromJid(userJid);
  const notes = store.get(key, []);
  const idx = notes.findIndex((n) => n.id === id);
  if (idx === -1) return false;
  notes.splice(idx, 1);
  store.set(key, notes);
  return true;
}

module.exports = { save, list, remove };
