// features/games.js — in-group game hosting. Deterministic, no AI needed for
// game logic (the LLM can route here via a tool, but games run on plain commands
// so they're instant and can't be talked out of by the model).
//
// Games:
//   trivia       — multiple-choice quiz questions (correct = +eco coins)
//   scramble     — guess the anagrammed word
//   guess        — guess the number 1..N (highest-first elimination)
//   riddle       — answer a riddle
//   blackjack    — casino-style 21 against the bot, betting economy coins
//   coinflip     — bet coins, call heads/tails
//
// All hosted per-chat. Starting a game in one group doesn't affect another.
const { Collection } = require('../db');
const economy = require('./economy');
const { numFromJid } = require('../utils/helpers');
const achievements = require('./achievements');

const store = new Collection('games', {}); // chatId -> { type, state, ... }
const LEADER = new Collection('game_scores', {}); // num -> wins

// ---------- question banks ----------
const TRIVIA = [
  { q: 'What is the capital of France?', a: 'Paris', opts: ['Paris', 'London', 'Berlin', 'Madrid'] },
  { q: 'How many continents are there?', a: '7', opts: ['5', '6', '7', '8'] },
  { q: 'What planet is known as the Red Planet?', a: 'Mars', opts: ['Venus', 'Mars', 'Jupiter', 'Mercury'] },
  { q: 'What is 9 x 8?', a: '72', opts: ['64', '72', '81', '63'] },
  { q: 'Which animal is the largest mammal?', a: 'Blue whale', opts: ['Elephant', 'Blue whale', 'Giraffe', 'Orca'] },
  { q: 'What gas do plants absorb from the air?', a: 'Carbon dioxide', opts: ['Oxygen', 'Carbon dioxide', 'Nitrogen', 'Hydrogen'] },
  { q: 'How many legs does a spider have?', a: '8', opts: ['6', '8', '10', '12'] },
  { q: 'What is the largest ocean?', a: 'Pacific', opts: ['Atlantic', 'Indian', 'Pacific', 'Arctic'] },
  { q: 'Which country is famous for the Great Wall?', a: 'China', opts: ['Japan', 'India', 'China', 'Korea'] },
  { q: 'What is H2O commonly known as?', a: 'Water', opts: ['Salt', 'Water', 'Oxygen', 'Milk'] },
  { q: 'How many sides does a hexagon have?', a: '6', opts: ['5', '6', '7', '8'] },
  { q: 'What is the smallest prime number?', a: '2', opts: ['0', '1', '2', '3'] },
];

const RIDDLES = [
  { r: "I speak without a mouth and hear without ears. What am I?", a: 'echo' },
  { r: "The more you take, the more you leave behind. What am I?", a: 'footsteps' },
  { r: "What has keys but can't open locks?", a: 'piano' },
  { r: "What gets wetter the more it dries?", a: 'towel' },
  { r: "What has a head, a tail, but no body?", a: 'coin' },
  { r: "What has hands but can't clap?", a: 'clock' },
  { r: "What goes up but never comes down?", a: 'age' },
  { r: "What has one eye but can't see?", a: 'needle' },
  { r: "What has legs but doesn't walk?", a: 'table' },
  { r: "I have cities, but no houses; mountains, but no trees; water, but no fish. What am I?", a: 'map' },
];

const WORDS = ['orange', 'banana', 'elephant', 'guitar', 'umbrella', 'diamond', 'mountain', 'airplane', 'sunflower', 'keyboard', 'chocolate', 'adventure', 'calendar', 'elephant', 'notebook', 'symphony'];

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- helpers ----------
function current(chatId) {
  return store.get(chatId, null);
}
function setGame(chatId, game) {
  store.set(chatId, game);
}
function end(chatId) {
  store.delete(chatId);
}
function addWin(userJid) {
  const key = numFromJid(userJid);
  return LEADER.update(key, (w = 0) => w + 1);
}
function leaderboard() {
  return Object.entries(LEADER.all())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
}

// ---------- game logic ----------
function startTrivia(chatId, senderJid) {
  const q = TRIVIA[Math.floor(Math.random() * TRIVIA.length)];
  const opts = shuffle(q.opts);
  const letters = ['A', 'B', 'C', 'D'];
  const lines = opts.map((o, i) => `*${letters[i]}* ${o}`).join('\n');
  setGame(chatId, { type: 'trivia', q, opts, answer: q.a, host: numFromJid(senderJid), started: Date.now() });
  return {
    text: `*🧠 Trivia!*\n${q.q}\n\n${lines}\n\nReply with the letter (A/B/C/D) or the answer. 30s on the clock!`,
    ttl: 30000,
  };
}

function startScramble(chatId, senderJid) {
  const word = WORDS[Math.floor(Math.random() * WORDS.length)];
  const scrambled = shuffle(word.split('')).join('');
  setGame(chatId, { type: 'scramble', answer: word, host: numFromJid(senderJid), started: Date.now() });
  return {
    text: `*🔤 Word Scramble!*\nUnscramble: *${scrambled}*\n\nFirst to answer correctly wins 100 coins. 30s!`,
    ttl: 30000,
  };
}

function startGuess(chatId, senderJid) {
  const max = 100;
  const target = Math.floor(Math.random() * max) + 1;
  setGame(chatId, { type: 'guess', target, max, host: numFromJid(senderJid), started: Date.now(), hints: 0 });
  return {
    text: `*🎯 Guess the Number!*\nI'm thinking of a number 1-${max}. First to guess it wins 150 coins. 60s!`,
    ttl: 60000,
  };
}

function startRiddle(chatId, senderJid) {
  const r = RIDDLES[Math.floor(Math.random() * RIDDLES.length)];
  setGame(chatId, { type: 'riddle', answer: r.a, host: numFromJid(senderJid), started: Date.now() });
  return {
    text: `*🤔 Riddle!*\n${r.r}\n\nFirst to answer correctly wins 120 coins. 45s!`,
    ttl: 45000,
  };
}

function deck() {
  const vals = [2,3,4,5,6,7,8,9,10,10,10,10,11];
  return vals[Math.floor(Math.random() * vals.length)];
}
function sum(h) {
  let s = h.reduce((a,b)=>a+b,0);
  let aces = h.filter(x=>x===11).length;
  while (s>21 && aces) { s -= 10; aces--; }
  return s;
}
function startBlackjack(chatId, senderJid, bet) {
  const player = [deck(), deck()];
  const dealer = [deck(), deck()];
  setGame(chatId, { type: 'blackjack', player, dealer, bet, host: numFromJid(senderJid), started: Date.now() });
  return {
    text: `*🃏 Blackjack!* Bet: ${bet} ${economy.CUR}\n\nYou: ${player.join(' + ')} = ${sum(player)}\nDealer shows: ${dealer[0]}\n\n*hit* or *stand*?`,
  };
}

function startCoinflip(chatId, senderJid, bet) {
  setGame(chatId, { type: 'coinflip', bet, host: numFromJid(senderJid), started: Date.now() });
  return {
    text: `*🪙 Coinflip!* Bet: ${bet} ${economy.CUR}\nCall it: *heads* or *tails*?`,
  };
}

// ---------- answer evaluation ----------
function resolveAnswer(chatId, userJid, text) {
  const game = current(chatId);
  if (!game) return null;
  const lower = text.trim().toLowerCase();
  const ansLower = String(game.answer).toLowerCase();

  let correct = false;
  if (game.type === 'trivia') {
    const letters = ['a','b','c','d'];
    const idx = letters.indexOf(lower);
    correct = idx !== -1 ? String(game.opts[idx]).toLowerCase() === ansLower : lower === ansLower;
  } else if (game.type === 'scramble' || game.type === 'riddle') {
    correct = lower === ansLower;
  } else {
    return null; // guess/blackjack/coinflip handled separately
  }

  if (!correct) return { correct: false };

  // win!
  const prize = game.type === 'trivia' ? 100 : game.type === 'scramble' ? 100 : 120;
  economy.addBalance(numFromJid(userJid), prize);
  const wins = addWin(userJid);
  end(chatId);
  return { correct: true, prize, wins };
}

function resolveGuess(chatId, userJid, text) {
  const game = current(chatId);
  if (!game || game.type !== 'guess') return null;
  const n = parseInt(text, 10);
  if (isNaN(n)) return null;
  if (n < game.target) { game.hints++; setGame(chatId, game); return { tooLow: true }; }
  if (n > game.target) { game.hints++; setGame(chatId, game); return { tooHigh: true }; }
  const prize = 150;
  economy.addBalance(numFromJid(userJid), prize);
  const wins = addWin(userJid);
  end(chatId);
  return { correct: true, prize, wins, target: game.target };
}

function resolveBlackjack(chatId, userJid, action) {
  const game = current(chatId);
  if (!game || game.type !== 'blackjack') return null;
  const bal = economy.getBalance(numFromJid(userJid));
  if (bal < game.bet) return { noFunds: true };

  if (action === 'hit') {
    game.player.push(deck());
    if (sum(game.player) > 21) {
      economy.addBalance(numFromJid(userJid), -game.bet);
      end(chatId);
      return { bust: true, hand: sum(game.player) };
    }
    setGame(chatId, game);
    return { hit: true, hand: sum(game.player) };
  }

  if (action === 'stand') {
    // dealer plays
    let d = game.dealer.slice();
    while (sum(d) < 17) d.push(deck());
    const p = sum(game.player);
    const de = sum(d);
    let result;
    if (de > 21 || p > de) { economy.addBalance(numFromJid(userJid), game.bet); result = 'win'; }
    else if (p === de) { result = 'push'; }
    else { economy.addBalance(numFromJid(userJid), -game.bet); result = 'lose'; }
    end(chatId);
    return { stand: true, player: p, dealer: de, result };
  }
  return null;
}

function resolveCoinflip(chatId, userJid, call) {
  const game = current(chatId);
  if (!game || game.type !== 'coinflip') return null;
  const bal = economy.getBalance(numFromJid(userJid));
  if (bal < game.bet) return { noFunds: true };
  const flip = Math.random() < 0.5 ? 'heads' : 'tails';
  const won = call === flip;
  economy.addBalance(numFromJid(userJid), won ? game.bet : -game.bet);
  if (won) addWin(userJid);
  end(chatId);
  return { flip, won, bet: game.bet };
}

// ---------- tic-tac-toe (vs bot) ----------
function startTtt(chatId, senderJid) {
  setGame(chatId, { type: 'ttt', board: Array(9).fill(null), turn: 'X', host: numFromJid(senderJid), started: Date.now() });
  return { text: '*⭕ Tic-Tac-Toe!*\nYou are X. Reply with a cell number 1-9:\n\n```\n1 2 3\n4 5 6\n7 8 9\n```' };
}
function tttBoardStr(board) {
  const s = board.map((c) => c || '·');
  return `${s[0]} ${s[1]} ${s[2]}\n${s[3]} ${s[4]} ${s[5]}\n${s[6]} ${s[7]} ${s[8]}`;
}
function tttWinner(b) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a,c,d] of lines) if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
  return b.every(Boolean) ? 'draw' : null;
}
function resolveTtt(chatId, userJid, cell) {
  const game = current(chatId);
  if (!game || game.type !== 'ttt') return null;
  const i = cell - 1;
  if (i < 0 || i > 8 || game.board[i]) return { invalid: true, text: '❌ That cell is taken or invalid. Pick 1-9:' };
  game.board[i] = 'X';
  let winner = tttWinner(game.board);
  if (winner) { const res = { win: winner === 'X', draw: winner === 'draw', board: tttBoardStr(game.board) }; end(chatId); if (res.win) addWin(userJid); return res; }
  // bot move (random open cell)
  const open = game.board.map((v, idx) => v ? null : idx).filter((v) => v !== null);
  if (open.length) { game.board[open[Math.floor(Math.random() * open.length)]] = 'O'; }
  winner = tttWinner(game.board);
  if (winner) { const res = { win: false, draw: winner === 'draw', board: tttBoardStr(game.board) }; end(chatId); return res; }
  setGame(chatId, game);
  return { turn: true, board: tttBoardStr(game.board) };
}

// ---------- hangman ----------
const HANG_WORDS = ['elephant', 'keyboard', 'mountain', 'chocolate', 'adventure', 'umbrella', 'diamond', 'symphony', 'calendar', 'notebook'];
function startHangman(chatId, senderJid) {
  const word = HANG_WORDS[Math.floor(Math.random() * HANG_WORDS.length)];
  setGame(chatId, { type: 'hangman', word, guessed: [], wrong: 0, host: numFromJid(senderJid), started: Date.now() });
  return { text: `*🎯 Hangman!*\nWord: ${word.replace(/./g, '_ ').trim()}\nGuess a letter!` };
}
function resolveHangman(chatId, userJid, letter) {
  const game = current(chatId);
  if (!game || game.type !== 'hangman') return null;
  const l = letter.toLowerCase();
  if (game.guessed.includes(l)) return { invalid: true, text: '❌ Already guessed that letter.' };
  game.guessed.push(l);
  if (!game.word.includes(l)) game.wrong++;
  const display = game.word.split('').map((c) => game.guessed.includes(c) ? c : '_').join(' ');
  if (game.wrong >= 6) { const w = game.word; end(chatId); return { lose: true, word: w, display }; }
  if (!game.word.split('').some((c) => !game.guessed.includes(c))) { end(chatId); addWin(userJid); return { win: true, display }; }
  setGame(chatId, game);
  return { turn: true, display, wrong: game.wrong, guessed: game.guessed.join(' ') };
}

// ---------- slot machine (bet coins) ----------
const SLOT_SYMBOLS = ['🍒', '🍋', '🍇', '💎', '7️⃣', '⭐'];
function startSlot(chatId, senderJid, bet) {
  setGame(chatId, { type: 'slot', bet, host: numFromJid(senderJid), started: Date.now() });
  return { text: `*🎰 Slot Machine!*\nBet: ${bet} ${economy.CUR}\nReply *spin* to play!` };
}
function resolveSlot(chatId, userJid, action) {
  const game = current(chatId);
  if (!game || game.type !== 'slot') return null;
  const bal = economy.getBalance(numFromJid(userJid));
  if (bal < game.bet) return { noFunds: true };
  const r1 = SLOT_SYMBOLS[Math.floor(Math.random() * SLOT_SYMBOLS.length)];
  const r2 = SLOT_SYMBOLS[Math.floor(Math.random() * SLOT_SYMBOLS.length)];
  const r3 = SLOT_SYMBOLS[Math.floor(Math.random() * SLOT_SYMBOLS.length)];
  const line = `${r1} ${r2} ${r3}`;
  let result, payout = 0;
  if (r1 === r2 && r2 === r3) { result = 'jackpot'; payout = game.bet * 5; }
  else if (r1 === r2 || r2 === r3 || r1 === r3) { result = 'pair'; payout = game.bet * 1.5; }
  else result = 'loss';
  if (payout > 0) economy.addBalance(numFromJid(userJid), payout);
  else economy.addBalance(numFromJid(userJid), -game.bet);
  end(chatId);
  return { line, result, payout: Math.round(payout), bet: game.bet };
}

// ---------- multiplayer quiz ----------
const QUIZ = [
  { q: 'What is the capital of Australia?', a: 'Canberra', opts: ['Sydney', 'Canberra', 'Melbourne', 'Perth'] },
  { q: 'Which element has the symbol Au?', a: 'Gold', opts: ['Silver', 'Gold', 'Copper', 'Aluminum'] },
  { q: 'How many players are on a football (soccer) team?', a: '11', opts: ['9', '10', '11', '12'] },
  { q: 'What is the largest planet?', a: 'Jupiter', opts: ['Earth', 'Saturn', 'Jupiter', 'Neptune'] },
  { q: 'Who painted the Mona Lisa?', a: 'Leonardo da Vinci', opts: ['Picasso', 'Van Gogh', 'Leonardo da Vinci', 'Rembrandt'] },
  { q: 'What is the chemical formula for water?', a: 'H2O', opts: ['CO2', 'H2O', 'O2', 'NaCl'] },
  { q: 'Which country has the most people?', a: 'India', opts: ['China', 'India', 'USA', 'Indonesia'] },
  { q: 'What is the fastest land animal?', a: 'Cheetah', opts: ['Lion', 'Horse', 'Cheetah', 'Leopard'] },
  { q: 'How many bones are in the adult human body?', a: '206', opts: ['196', '206', '216', '226'] },
  { q: 'What language is spoken in Brazil?', a: 'Portuguese', opts: ['Spanish', 'Portuguese', 'French', 'English'] },
];
function startQuiz(chatId, senderJid) {
  const qi = Math.floor(Math.random() * QUIZ.length);
  const q = QUIZ[qi];
  const opts = shuffle(q.opts);
  setGame(chatId, { type: 'quiz', q, opts, answer: q.a, scores: {}, host: numFromJid(senderJid), started: Date.now() });
  return { text: `*🏆 Multiplayer Quiz!*\n${q.q}\n\n${opts.map((o, i) => `${['A','B','C','D'][i]}) ${o}`).join('\n')}\n\nFirst to answer correctly wins 150 coins!` };
}
function resolveQuiz(chatId, userJid, answer) {
  const game = current(chatId);
  if (!game || game.type !== 'quiz') return null;
  const letters = ['a','b','c','d'];
  const idx = letters.indexOf(answer.toLowerCase());
  const correct = idx !== -1 ? String(game.opts[idx]).toLowerCase() === game.answer.toLowerCase() : answer.toLowerCase() === game.answer.toLowerCase();
  if (!correct) return { wrong: true };
  economy.addBalance(numFromJid(userJid), 150);
  addWin(userJid);
  end(chatId);
  return { correct: true, answer: game.answer };
}

// ---------- word chain (multiplayer) ----------
const CHAIN_WORDS = [
  'apple','banana','orange','grape','mango','watermelon','strawberry','cherry','lemon','peach',
  'cat','dog','bird','fish','lion','tiger','bear','wolf','fox','deer',
  'sun','moon','star','sky','cloud','rain','snow','wind','fire','earth',
  'car','bus','train','plane','boat','bike','truck','taxi','ship','jeep',
  'red','blue','green','black','white','gold','silver','pink','yellow','brown',
];
function startChain(chatId, senderJid) {
  const word = CHAIN_WORDS[Math.floor(Math.random() * CHAIN_WORDS.length)];
  setGame(chatId, { type: 'chain', word, last: word, used: [word], players: {}, host: numFromJid(senderJid), started: Date.now() });
  return { text: `*🔗 Word Chain!*\nStart word: *${word}*\nNext word must start with the last letter (${word.slice(-1)}). Any player can continue. First to run out or repeat loses!` };
}
function resolveChain(chatId, userJid, word) {
  const game = current(chatId);
  if (!game || game.type !== 'chain') return null;
  const w = word.toLowerCase();
  if (!/^[a-z]+$/.test(w)) return { invalid: true, text: '❌ Letters only.' };
  const lastLetter = game.last.slice(-1);
  if (w[0] !== lastLetter) return { invalid: true, text: `❌ Word must start with "${lastLetter}".` };
  if (game.used.includes(w)) return { invalid: true, text: `❌ "${w}" already used. Lose a turn!` };
  game.used.push(w);
  game.last = w;
  const num = numFromJid(userJid);
  game.players[num] = (game.players[num] || 0) + 1;
  setGame(chatId, game);
  // AI opponent (simple): pick a word starting with the new last letter
  const next = CHAIN_WORDS.find((cw) => cw[0] === w.slice(-1) && !game.used.includes(cw));
  if (next) {
    game.used.push(next);
    game.last = next;
    setGame(chatId, game);
    return { turn: true, word: w, ai: next, display: `${w} → ${next}` };
  }
  return { turn: true, word: w, ai: null, display: w };
}

// ---------- guess the emoji (multiplayer) ----------
const EMOJI_PUZZLES = [
  { emoji: '🕵️🔍', hint: 'Detective game', a: 'among us' },
  { emoji: '🌞🌊🏖', hint: 'Summer spot', a: 'beach' },
  { emoji: '🍕🧀🍅', hint: 'Italian food', a: 'pizza' },
  { emoji: '🚗🏁', hint: 'Racing', a: 'f1' },
  { emoji: '🎸🎤🎶', hint: 'Live music', a: 'concert' },
  { emoji: '📚🏫🎓', hint: 'School', a: 'student' },
  { emoji: '🌌🚀🪐', hint: 'Outer space', a: 'space' },
  { emoji: '🎬🍿📽', hint: 'Watch films', a: 'cinema' },
  { emoji: '💻⌨️🖱', hint: 'Work tool', a: 'computer' },
  { emoji: '⚽🏆🥅', hint: 'Sport', a: 'football' },
];
function startEmojiGame(chatId, senderJid) {
  const p = EMOJI_PUZZLES[Math.floor(Math.random() * EMOJI_PUZZLES.length)];
  setGame(chatId, { type: 'emoji', puzzle: p, solved: false, host: numFromJid(senderJid), started: Date.now() });
  return { text: `*🎭 Guess the Emoji!*\n${p.emoji}\nHint: ${p.hint}\n\nFirst correct answer wins 100 coins!` };
}
function resolveEmojiGame(chatId, userJid, guess) {
  const game = current(chatId);
  if (!game || game.type !== 'emoji' || game.solved) return null;
  if (guess.toLowerCase() === game.puzzle.a) {
    game.solved = true;
    economy.addBalance(numFromJid(userJid), 100);
    addWin(userJid);
    end(chatId);
    return { correct: true, answer: game.puzzle.a };
  }
  return { wrong: true };
}

// ---------- would you rather (multiplayer vote) ----------
const WYR = [
  ['Have the ability to fly', 'Be invisible at will'],
  ['Never need sleep', 'Never need to eat'],
  ['Be super strong', 'Be super smart'],
  ['Travel to the past', 'Travel to the future'],
  ['Have infinite money', 'Have infinite time'],
  ['Be famous', 'Be rich but unknown'],
  ['Speak all languages', 'Play every instrument'],
  ['Read minds', 'See the future'],
];
function startWyr(chatId, senderJid) {
  const p = WYR[Math.floor(Math.random() * WYR.length)];
  setGame(chatId, { type: 'wyr', a: p[0], b: p[1], votes: { A: 0, B: 0 }, voters: {}, host: numFromJid(senderJid), started: Date.now() });
  return { text: `*⚖️ Would You Rather?*\nA) ${p[0]}\nB) ${p[1]}\n\nEveryone reply A or B to vote!` };
}
function resolveWyr(chatId, userJid, vote) {
  const game = current(chatId);
  if (!game || game.type !== 'wyr') return null;
  const v = vote.toUpperCase();
  if (v !== 'A' && v !== 'B') return { invalid: true };
  const num = numFromJid(userJid);
  if (game.voters[num]) return { voted: true };
  game.voters[num] = v;
  game.votes[v]++;
  setGame(chatId, game);
  return { vote: v, totalA: game.votes.A, totalB: game.votes.B };
}

// ---------- word grid (Wordle-style: guess the 5-letter word in 6 tries) ----------
const WORDGRID_WORDS = [
  'apple', 'grape', 'mango', 'peach', 'lemon', 'melon', 'olive', 'plums',
  'chair', 'table', 'couch', 'lamp', 'clock', 'brush', 'towel', 'plate',
  'river', 'ocean', 'cloud', 'storm', 'beach', 'stone', 'forest', 'field',
  'happy', 'brave', 'quiet', 'sharp', 'quick', 'proud', 'eager', 'loyal',
  'music', 'dance', 'paint', 'write', 'dream', 'smile', 'laugh', 'shout',
  'tiger', 'eagle', 'whale', 'zebra', 'horse', 'sheep', 'mouse', 'snake',
].filter((w) => w.length === 5);

// ---------- rock-paper-scissors duel (two real users, optional wager, hidden moves) ----------
const RPS_BEATS = { rock: 'scissors', paper: 'rock', scissors: 'paper' };

function startRpsDuel(chatId, challengerJid, opponentJid, wager = 0) {
  const challengerNum = numFromJid(challengerJid);
  const opponentNum = numFromJid(opponentJid);
  if (challengerNum === opponentNum) return { ok: false, error: "Can't duel yourself." };
  if (wager > 0) {
    const bal = economy.getBalance(challengerNum);
    if (bal < wager) return { ok: false, error: `Not enough to wager ${wager} — you have ${bal}.` };
  }
  setGame(chatId, { type: 'rps', challenger: challengerJid, opponent: opponentJid, wager, choices: {} });
  return {
    ok: true,
    text: `🪨📄✂️ *RPS duel!* ${wager > 0 ? `Wager: ${wager}. ` : ''}Both players reply with rock, paper, or scissors (kept hidden until both are in).`,
  };
}

/** Returns { invalid: true } for a non-participant/bad move, { waiting: true } if only one
 *  side has moved so far, or the final result once both sides are in. */
function resolveRpsDuel(chatId, senderJid, text) {
  const game = current(chatId);
  if (!game || game.type !== 'rps') return null;
  const move = text.toLowerCase().trim();
  if (!['rock', 'paper', 'scissors'].includes(move)) return { invalid: true };

  const senderNum = numFromJid(senderJid);
  const isChallenger = senderNum === numFromJid(game.challenger);
  const isOpponent = senderNum === numFromJid(game.opponent);
  if (!isChallenger && !isOpponent) return { invalid: true, notParticipant: true };

  const role = isChallenger ? 'challenger' : 'opponent';
  if (game.choices[role]) return { invalid: true, alreadyMoved: true };
  game.choices[role] = move;

  if (!game.choices.challenger || !game.choices.opponent) {
    setGame(chatId, game);
    return { waiting: true };
  }

  // both in — resolve
  end(chatId);
  const c = game.choices.challenger, o = game.choices.opponent;
  let winner = null; // 'challenger' | 'opponent' | null (tie)
  if (c !== o) winner = RPS_BEATS[c] === o ? 'challenger' : 'opponent';

  if (game.wager > 0 && winner) {
    const winnerId = winner === 'challenger' ? numFromJid(game.challenger) : numFromJid(game.opponent);
    const loserId = winner === 'challenger' ? numFromJid(game.opponent) : numFromJid(game.challenger);
    economy.addBalance(winnerId, game.wager);
    economy.addBalance(loserId, -game.wager);
  }
  if (winner) addWin(winner === 'challenger' ? game.challenger : game.opponent);

  return {
    over: true,
    challenger: game.challenger, opponent: game.opponent,
    challengerMove: c, opponentMove: o,
    winner, wager: game.wager,
  };
}

function startWordgrid(chatId, senderJid) {
  const word = WORDGRID_WORDS[Math.floor(Math.random() * WORDGRID_WORDS.length)];
  setGame(chatId, { type: 'wordgrid', word, guesses: [], host: numFromJid(senderJid), started: Date.now() });
  return {
    text: `*🟩 Wordgrid!*\nGuess the 5-letter word in 6 tries.\nReply with a 5-letter word.\n\n🟩 = right letter, right spot\n🟨 = right letter, wrong spot\n⬛ = not in the word`,
  };
}

/** Wordle scoring: exact matches first, then yellow for remaining-letter matches
 *  (handles repeated letters correctly, e.g. guessing "apple" against "grape"). */
function scoreWordgrid(guess, word) {
  const g = guess.split('');
  const w = word.split('');
  const result = new Array(5).fill('⬛');
  const wLeft = w.slice();
  // pass 1: greens
  for (let i = 0; i < 5; i++) {
    if (g[i] === w[i]) { result[i] = '🟩'; wLeft[i] = null; }
  }
  // pass 2: yellows
  for (let i = 0; i < 5; i++) {
    if (result[i] === '🟩') continue;
    const idx = wLeft.indexOf(g[i]);
    if (idx !== -1) { result[i] = '🟨'; wLeft[idx] = null; }
  }
  return result.join('');
}

function resolveWordgrid(chatId, userJid, text) {
  const game = current(chatId);
  if (!game || game.type !== 'wordgrid') return null;
  const guess = text.toLowerCase();
  if (!/^[a-z]{5}$/.test(guess)) return { invalid: true, text: '❌ Guess must be exactly 5 letters.' };

  const row = scoreWordgrid(guess, game.word);
  game.guesses.push({ guess, row });
  const won = guess === game.word;

  if (won || game.guesses.length >= 6) {
    end(chatId);
    if (won) addWin(userJid);
    const achievement = won ? achievements.unlock(numFromJid(userJid), 'wordgrid_win') : null;
    const grid = game.guesses.map((g) => `${g.row}  ${g.guess.toUpperCase()}`).join('\n');
    return { over: true, won, word: game.word, grid, tries: game.guesses.length, achievement };
  }

  setGame(chatId, game);
  const grid = game.guesses.map((g) => `${g.row}  ${g.guess.toUpperCase()}`).join('\n');
  return { over: false, grid, triesLeft: 6 - game.guesses.length };
}

module.exports = {
  current, setGame, end, addWin, leaderboard,
  startTrivia, startScramble, startGuess, startRiddle, startBlackjack, startCoinflip,
  resolveAnswer, resolveGuess, resolveBlackjack, resolveCoinflip,
  startTtt, resolveTtt, startHangman, resolveHangman,
  startSlot, resolveSlot, startQuiz, resolveQuiz,
  startChain, resolveChain, startEmojiGame, resolveEmojiGame, startWyr, resolveWyr,
  startWordgrid, resolveWordgrid,
  startRpsDuel, resolveRpsDuel,
};
