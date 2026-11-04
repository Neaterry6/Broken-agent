// features/roles.js — runtime role management layered on top of the static .env
// owner. Supports addowner / addadmin / addsudo at runtime (persisted to disk via
// the db Collection, so it survives restarts).
//
// Hierarchy (highest to lowest): owner > sudo > admin > group-admin > member.
const { Collection } = require('../db');
const { numFromJid } = require('../utils/helpers');
const config = require('../config');

const store = new Collection('roles', { owners: [], sudo: [], admins: [] });

function _norm(jidOrNum) {
  return String(jidOrNum).split('@')[0].split(':')[0];
}

function all() {
  return store.get('roles', { owners: [], sudo: [], admins: [] });
}
function save(r) {
  store.set('roles', r);
}

// --- getters ---
function isStaticOwner(num) {
  return config.ownerIds.includes(_norm(num));
}
function isOwner(jidOrNum) {
  const n = _norm(jidOrNum);
  return isStaticOwner(n) || all().owners.includes(n);
}
function isSudo(jidOrNum) {
  const n = _norm(jidOrNum);
  return isOwner(n) || all().sudo.includes(n);
}
function isAdmin(jidOrNum) {
  const n = _norm(jidOrNum);
  return isSudo(n) || all().admins.includes(n);
}

// --- mutators (all guarded by caller checking isOwner) ---
function addOwner(jidOrNum) {
  const n = _norm(jidOrNum);
  const r = all();
  if (!r.owners.includes(n)) r.owners.push(n);
  save(r);
  return n;
}
function removeOwner(jidOrNum) {
  const n = _norm(jidOrNum);
  if (isStaticOwner(n)) return null; // can't remove a .env owner
  const r = all();
  r.owners = r.owners.filter((x) => x !== n);
  r.sudo = r.sudo.filter((x) => x !== n);
  r.admins = r.admins.filter((x) => x !== n);
  save(r);
  return n;
}
function addSudo(jidOrNum) {
  const n = _norm(jidOrNum);
  const r = all();
  if (!r.sudo.includes(n)) r.sudo.push(n);
  save(r);
  return n;
}
function removeSudo(jidOrNum) {
  const n = _norm(jidOrNum);
  const r = all();
  r.sudo = r.sudo.filter((x) => x !== n);
  save(r);
  return n;
}
function addAdmin(jidOrNum) {
  const n = _norm(jidOrNum);
  const r = all();
  if (!r.admins.includes(n)) r.admins.push(n);
  save(r);
  return n;
}
function removeAdmin(jidOrNum) {
  const n = _norm(jidOrNum);
  const r = all();
  r.admins = r.admins.filter((x) => x !== n);
  save(r);
  return n;
}

function list() {
  const r = all();
  return {
    owners: r.owners,
    sudo: r.sudo,
    admins: r.admins,
    staticOwners: config.ownerIds,
  };
}

module.exports = {
  isOwner, isSudo, isAdmin, isStaticOwner,
  addOwner, removeOwner, addSudo, removeSudo, addAdmin, removeAdmin,
  list,
};
