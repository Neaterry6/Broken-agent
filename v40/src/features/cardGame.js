// features/cardGame.js — an original monster-collecting card game: open packs with virtual
// currency, build a collection, battle another user's best card. All creatures, names, and
// art descriptions here are original — not Pokémon's characters/IP, just the same genre of
// "collect creatures with types and stats, battle them" mechanic.
const { Collection } = require('../db');
const economy = require('./economy');
const config = require('../config');
const achievements = require('./achievements');

const collections = new Collection('card_collections', {}); // userId -> [{ id, cardId, obtainedAt }]
const cardCooldowns = new Collection('card_cooldowns', {});
const winStreaks = new Collection('card_win_streaks', {}); // userId -> current consecutive-win count

const CUR = economy.CUR;
const PACK_COST = config.cardGame?.packCost ?? 150;
const CARDS_PER_PACK = 3;
const BATTLE_COOLDOWN_MS = (config.cardGame?.battleCooldownMin ?? 10) * 60 * 1000;
const BATTLE_STAKE = config.cardGame?.battleStake ?? 50;

// Original creature roster. Rarity affects drop odds and base stat scaling.
const RARITY_WEIGHTS = { common: 60, uncommon: 25, rare: 12, legendary: 3 };
const RARITY_MULT = { common: 1, uncommon: 1.3, rare: 1.7, legendary: 2.3 };

const ROSTER = [
  { id: 'emberpup', name: 'Emberpup', type: 'Fire', rarity: 'common', base: { hp: 30, atk: 8, def: 4 }, emoji: '🐕‍🔥' },
  { id: 'driftmoth', name: 'Driftmoth', type: 'Wind', rarity: 'common', base: { hp: 26, atk: 7, def: 5 }, emoji: '🦋' },
  { id: 'pebblecrab', name: 'Pebblecrab', type: 'Earth', rarity: 'common', base: { hp: 34, atk: 6, def: 9 }, emoji: '🦀' },
  { id: 'sprigling', name: 'Sprigling', type: 'Grass', rarity: 'common', base: { hp: 28, atk: 7, def: 6 }, emoji: '🌱' },
  { id: 'tidalfin', name: 'Tidalfin', type: 'Water', rarity: 'common', base: { hp: 32, atk: 7, def: 5 }, emoji: '🐟' },
  { id: 'sparkmite', name: 'Sparkmite', type: 'Electric', rarity: 'uncommon', base: { hp: 24, atk: 11, def: 4 }, emoji: '⚡' },
  { id: 'frostail', name: 'Frostail', type: 'Ice', rarity: 'uncommon', base: { hp: 30, atk: 9, def: 7 }, emoji: '❄️' },
  { id: 'duskhowl', name: 'Duskhowl', type: 'Shadow', rarity: 'uncommon', base: { hp: 28, atk: 10, def: 6 }, emoji: '🌑' },
  { id: 'brightfawn', name: 'Brightfawn', type: 'Light', rarity: 'uncommon', base: { hp: 29, atk: 9, def: 7 }, emoji: '✨' },
  { id: 'boulderback', name: 'Boulderback', type: 'Earth', rarity: 'rare', base: { hp: 42, atk: 12, def: 12 }, emoji: '🗿' },
  { id: 'gale_serpent', name: 'Gale Serpent', type: 'Wind', rarity: 'rare', base: { hp: 34, atk: 15, def: 8 }, emoji: '🐍' },
  { id: 'magmakin', name: 'Magmakin', type: 'Fire', rarity: 'rare', base: { hp: 36, atk: 16, def: 7 }, emoji: '🌋' },
  { id: 'voidling', name: 'Voidling', type: 'Shadow', rarity: 'rare', base: { hp: 33, atk: 14, def: 10 }, emoji: '🕳️' },
  { id: 'stormwyrm', name: 'Stormwyrm', type: 'Electric', rarity: 'legendary', base: { hp: 48, atk: 20, def: 14 }, emoji: '🐉' },
  { id: 'sunphoenix', name: 'Sunphoenix', type: 'Light', rarity: 'legendary', base: { hp: 44, atk: 19, def: 15 }, emoji: '🔥🦅' },
  { id: 'abysstitan', name: 'Abysstitan', type: 'Water', rarity: 'legendary', base: { hp: 52, atk: 18, def: 16 }, emoji: '🐋' },
];

// Simple rock-paper-scissors-ish type chart for a small "super effective" bonus.
const STRONG_AGAINST = {
  Fire: 'Grass', Grass: 'Water', Water: 'Fire',
  Electric: 'Water', Earth: 'Electric', Wind: 'Earth',
  Ice: 'Wind', Light: 'Shadow', Shadow: 'Light',
};

function weightedPick() {
  const total = Object.values(RARITY_WEIGHTS).reduce((a, b) => a + b, 0);
  let roll = Math.random() * total;
  for (const [rarity, weight] of Object.entries(RARITY_WEIGHTS)) {
    if (roll < weight) {
      const pool = ROSTER.filter((c) => c.rarity === rarity);
      return pool[Math.floor(Math.random() * pool.length)];
    }
    roll -= weight;
  }
  return ROSTER[0];
}

function getCollection(userId) {
  return collections.get(userId, []);
}

function cardById(cardId) {
  return ROSTER.find((c) => c.id === cardId) || null;
}

/** Open a pack: costs PACK_COST currency, grants CARDS_PER_PACK random cards. */
function openPack(userId) {
  const bal = economy.getBalance(userId);
  if (bal < PACK_COST) {
    return { ok: false, error: `Not enough ${CUR} — a pack costs ${PACK_COST}, you have ${bal}.` };
  }
  economy.addBalance(userId, -PACK_COST);
  const owned = getCollection(userId);
  const drawn = [];
  for (let i = 0; i < CARDS_PER_PACK; i++) {
    const card = weightedPick();
    const entry = { cardId: card.id, obtainedAt: Date.now() };
    owned.push(entry);
    drawn.push(card);
  }
  collections.set(userId, owned);
  const unlocked = [];
  const first = achievements.unlock(userId, 'first_pack');
  if (first) unlocked.push(first);
  if (drawn.some((c) => c.rarity === 'legendary')) {
    const legendary = achievements.unlock(userId, 'legendary_pull');
    if (legendary) unlocked.push(legendary);
  }
  return { ok: true, drawn, cost: PACK_COST, balance: economy.getBalance(userId), achievements: unlocked };
}

/** Effective power of a card instance — flat, no leveling system (keeps this simple). */
function power(card) {
  const mult = RARITY_MULT[card.rarity] || 1;
  return {
    hp: Math.round(card.base.hp * mult),
    atk: Math.round(card.base.atk * mult),
    def: Math.round(card.base.def * mult),
  };
}

/** Pick the strongest card in a user's collection (by total stat sum). Null if empty. */
function bestCard(userId) {
  const owned = getCollection(userId);
  if (!owned.length) return null;
  let best = null, bestScore = -1;
  for (const entry of owned) {
    const card = cardById(entry.cardId);
    if (!card) continue;
    const p = power(card);
    const score = p.hp + p.atk + p.def;
    if (score > bestScore) { bestScore = score; best = card; }
  }
  return best;
}

function _cooldownKey(userId) {
  return `battle:${userId}`;
}

/**
 * Battle: each user's strongest card fights. Deterministic turn simulation (attacker's
 * atk - defender's def, floor 1 damage, alternating turns) with a small bonus if the
 * attacker's type is "strong against" the defender's. Loser's stake goes to the winner.
 */
function battle(challengerId, opponentId) {
  if (challengerId === opponentId) return { ok: false, error: "Can't battle yourself." };

  const key = _cooldownKey(challengerId);
  const last = cardCooldowns.get(key, 0);
  const remaining = last + BATTLE_COOLDOWN_MS - Date.now();
  if (remaining > 0) {
    return { ok: false, error: `Battle on cooldown — try again in ${Math.ceil(remaining / 60000)}m.` };
  }

  const myCard = bestCard(challengerId);
  const theirCard = bestCard(opponentId);
  if (!myCard) return { ok: false, error: "You don't have any cards yet — open a pack first." };
  if (!theirCard) return { ok: false, error: "They don't have any cards yet." };

  const stake = Math.min(BATTLE_STAKE, economy.getBalance(challengerId), economy.getBalance(opponentId));

  const a = { card: myCard, ...power(myCard) };
  const b = { card: theirCard, ...power(theirCard) };
  const log = [];
  let turn = 0;
  while (a.hp > 0 && b.hp > 0 && turn < 50) {
    const attacker = turn % 2 === 0 ? a : b;
    const defender = turn % 2 === 0 ? b : a;
    let dmg = Math.max(1, attacker.atk - Math.floor(defender.def / 2));
    if (STRONG_AGAINST[attacker.card.type] === defender.card.type) dmg = Math.round(dmg * 1.4);
    defender.hp -= dmg;
    log.push(`${attacker.card.emoji} ${attacker.card.name} hits ${defender.card.name} for ${dmg}`);
    turn++;
  }

  cardCooldowns.set(key, Date.now());

  const challengerWon = b.hp <= 0 && a.hp > 0;
  if (stake > 0) {
    if (challengerWon) { economy.addBalance(challengerId, stake); economy.addBalance(opponentId, -stake); }
    else { economy.addBalance(opponentId, stake); economy.addBalance(challengerId, -stake); }
  }

  // win streak + achievements — only the winner's streak advances, loser's resets
  const winnerId = challengerWon ? challengerId : opponentId;
  const loserId = challengerWon ? opponentId : challengerId;
  const newStreak = winStreaks.update(winnerId, (s) => (s || 0) + 1, 0);
  winStreaks.set(loserId, 0);
  const unlocked = [];
  const firstWin = achievements.unlock(winnerId, 'first_win');
  if (firstWin) unlocked.push({ userId: winnerId, ...firstWin });
  if (newStreak >= 5) {
    const streakAch = achievements.unlock(winnerId, 'battle_streak_5');
    if (streakAch) unlocked.push({ userId: winnerId, ...streakAch });
  }

  return {
    ok: true,
    myCard: myCard.name, theirCard: theirCard.name,
    log: log.slice(0, 12), // cap the log so it doesn't flood chat
    winner: challengerWon ? 'challenger' : 'opponent',
    stake,
    achievements: unlocked,
    // visualization data — max HP (starting) vs. final HP (clamped at 0), for a battle card
    visual: {
      challenger: { card: myCard, maxHp: power(myCard).hp, finalHp: Math.max(0, a.hp) },
      opponent: { card: theirCard, maxHp: power(theirCard).hp, finalHp: Math.max(0, b.hp) },
    },
  };
}

function leaderboard(limit = 10) {
  const all = collections.all();
  return Object.entries(all)
    .map(([userId, owned]) => ({ userId, count: owned.length }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

module.exports = { openPack, getCollection, cardById, bestCard, battle, leaderboard, ROSTER, CUR, PACK_COST };
