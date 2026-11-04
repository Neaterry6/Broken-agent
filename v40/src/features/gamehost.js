// features/gamehost.js — wires the games module into the router as deterministic,
// prefix-less game commands + answer interception. Runs BEFORE the AI agent so a
// game in progress always gets its answer consumed here, never sent to the LLM.
const games = require('./games');
const economy = require('./economy');
const names = require('./names');
const { numFromJid } = require('../utils/helpers');

// Trigger words that start each game (lowercase, whole-word).
const START_RE = {
  trivia: /^(trivia|game\s+trivia|start\s+(a\s+)?trivia)/i,
  scramble: /^(scramble|word\s+scramble|unscramble)/i,
  guess: /^(guess\s+(the\s+)?number|number\s+game|guess\s+my\s+number)/i,
  riddle: /^(riddle|ask\s+(me\s+)?a\s+riddle)/i,
  blackjack: /^(blackjack|21|bj)\b/i,
  coinflip: /^(coin\s?flip|flip\s+(a\s+)?coin|heads\s+or\s+tails)/i,
  ttt: /^(tic[\s-]*tac[\s-]*toe|ttt)\b/i,
  hangman: /^(hangman)\b/i,
  slot: /^slot\b/i,
  quiz: /^(quiz|multiplayer\s+quiz)\b/i,
  chain: /^(word\s*chain|chain\s+game|wordchain)/i,
  emoji: /^(guess\s+the\s+emoji|emoji\s+game|guessemoji)/i,
  wyr: /^(would\s+you\s+rather|wyr)\b/i,
  wordgrid: /^(wordgrid|word\s*grid|wordle)\b/i,
};

// Patterns to recognize in-chat game answers / actions.
const ACTION_RE = /^(hit|stand)$/i;
const COIN_CALL_RE = /^(heads|tails)$/i;
const LEADER_RE = /^(game\s+)?(leaderboard|scores)\b/i;
const STOP_RE = /^(stop|end|cancel)\s+(the\s+)?game$/i;

function matchStart(text) {
  for (const [type, re] of Object.entries(START_RE)) {
    if (re.test(text)) return type;
  }
  return null;
}

function coinAmount(text) {
  // parse any amount, including k/m/b suffixes (10k, 1m, 500) and "for/bet 500"
  const m = text.match(/for\s+([\d.,]+[kmb]?)|bet\s+([\d.,]+[kmb]?)|\s([\d.,]+[kmb]?)\s*$/i);
  const raw = m ? (m[1] || m[2] || m[3]) : '';
  if (!raw) return 0;
  const mult = /k$/i.test(raw) ? 1000 : /m$/i.test(raw) ? 1000000 : /b$/i.test(raw) ? 1000000000 : 1;
  const num = parseFloat(raw.replace(/[kmb]$/i, ''));
  const n = Math.floor(num * mult);
  return isNaN(n) ? 0 : n;
}

/**
 * Returns a { handled: true, text } if this message should be consumed as game
 * interaction, or { handled: false } to let the normal pipeline continue.
 */
function route(sock, jid, senderJid, text) {
  const cur = games.current(jid);
  const t = (text || '').trim();

  // --- in-progress game answer interception ---
  if (cur) {
    // blackjack actions
    if (cur.type === 'blackjack' && ACTION_RE.test(t)) {
      const res = games.resolveBlackjack(jid, senderJid, t.toLowerCase());
      if (res.noFunds) return { handled: true, text: '❌ Not enough coins for that bet.' };
      if (res.bust) return { handled: true, text: `💥 Bust! You went over 21 (${res.hand}). Lost ${cur.bet} ${economy.CUR}.` };
      if (res.hit) return { handled: true, text: `You: ${cur.player.join(' + ')} = ${res.hand}\nDealer shows: ${cur.dealer[0]}\n\n*hit* or *stand*?` };
      if (res.stand) {
        const outcome = res.result === 'win' ? `🎉 You win! +${cur.bet} ${economy.CUR}` : res.result === 'push' ? '🤝 Push — bet returned.' : `😞 Dealer wins. -${cur.bet} ${economy.CUR}`;
        return { handled: true, text: `🃏 Your hand: ${res.player} | Dealer: ${res.dealer}\n${outcome}` };
      }
    }

    // coinflip call
    if (cur.type === 'coinflip' && COIN_CALL_RE.test(t)) {
      const res = games.resolveCoinflip(jid, senderJid, t.toLowerCase());
      if (res.noFunds) return { handled: true, text: '❌ Not enough coins for that bet.' };
      const winTxt = res.won ? `🎉 It's ${res.flip}! You win +${res.bet} ${economy.CUR}` : `😞 It's ${res.flip}. You lose ${res.bet} ${economy.CUR}`;
      return { handled: true, text: '🪙 ' + winTxt };
    }

    // number guess
    if (cur.type === 'guess' && /^\d{1,3}$/.test(t)) {
      const res = games.resolveGuess(jid, senderJid, t);
      if (res.tooLow) return { handled: true, text: `📉 Higher than ${t}. Keep guessing!` };
      if (res.tooHigh) return { handled: true, text: `📈 Lower than ${t}. Keep guessing!` };
      if (res.correct) return { handled: true, text: `🎯 Correct! It was ${res.target}. +${res.prize} ${economy.CUR}!` };
    }

    // trivia / scramble / riddle answers
    if (cur.type === 'trivia' || cur.type === 'scramble' || cur.type === 'riddle') {
      if (t.split(/\s+/).length <= 5) {
        const res = games.resolveAnswer(jid, senderJid, t);
        if (res && res.correct) return { handled: true, text: `🎉 Correct, ${names.mentionLabel(senderJid, jid)}! +${res.prize} ${economy.CUR}` };
        if (res && !res.correct && t.length <= 12) {
          return { handled: true, text: `❌ Nope. Keep trying!` };
        }
      }
    }

    // tic-tac-toe move
    if (cur.type === 'ttt' && /^[1-9]$/.test(t)) {
      const res = games.resolveTtt(jid, senderJid, parseInt(t, 10));
      if (!res) return { handled: true, text: '❌ Invalid move.' };
      if (res.invalid) return { handled: true, text: res.text };
      if (res.win) return { handled: true, text: `🎉 You win!\n${res.board}` };
      if (res.draw) return { handled: true, text: `🤝 Draw!\n${res.board}` };
      if (res.win === false) return { handled: true, text: `💀 I win!\n${res.board}` };
      return { handled: true, text: `You moved. My turn...\n${res.board}\n\nYour move (1-9):` };
    }

    // hangman letter
    if (cur.type === 'hangman' && /^[a-z]$/i.test(t)) {
      const res = games.resolveHangman(jid, senderJid, t);
      if (!res) return { handled: true, text: '❌ Invalid.' };
      if (res.invalid) return { handled: true, text: res.text };
      if (res.lose) return { handled: true, text: `💀 You lost! The word was: ${res.word}` };
      if (res.win) return { handled: true, text: `🎉 You got it! ${res.display}` };
      return { handled: true, text: `Word: ${res.display}\nWrong: ${res.wrong}/6 | Guessed: ${res.guessed}` };
    }

    // slot spin
    if (cur.type === 'slot' && /^spin$/i.test(t)) {
      const res = games.resolveSlot(jid, senderJid, 'spin');
      if (res.noFunds) return { handled: true, text: '❌ Not enough coins.' };
      if (res.result === 'jackpot') return { handled: true, text: `🎰 ${res.line}\n💰 JACKPOT! +${res.payout} ${economy.CUR}!` };
      if (res.result === 'pair') return { handled: true, text: `🎰 ${res.line}\n✨ Pair! +${res.payout} ${economy.CUR}` };
      return { handled: true, text: `🎰 ${res.line}\n😞 No luck. -${res.bet} ${economy.CUR}` };
    }

    // quiz answer
    if (cur.type === 'quiz' && /^[a-d]$/i.test(t)) {
      const res = games.resolveQuiz(jid, senderJid, t);
      if (res.wrong) return { handled: true, text: '❌ Wrong! Keep guessing.' };
      if (res.correct) return { handled: true, text: `🎉 Correct, ${names.mentionLabel(senderJid, jid)}! It was ${res.answer}. +150 ${economy.CUR}` };
    }

    // word chain
    if (cur.type === 'chain' && /^[a-z]{2,20}$/i.test(t)) {
      const res = games.resolveChain(jid, senderJid, t);
      if (res.invalid) return { handled: true, text: res.text };
      if (res.ai) return { handled: true, text: `${res.word} → ${res.ai}\n\nYou: ${res.ai.slice(-1)}...` };
      return { handled: true, text: `${res.word}. No AI reply — you pick a word starting with "${res.word.slice(-1)}".` };
    }

    // guess the emoji
    if (cur.type === 'emoji') {
      const res = games.resolveEmojiGame(jid, senderJid, t);
      if (res && res.correct) return { handled: true, text: `🎉 Correct, ${names.mentionLabel(senderJid, jid)}! It was ${res.answer}. +100 ${economy.CUR}` };
      if (res && res.wrong) return { handled: true, text: '❌ Nope, keep guessing!' };
    }

    // would you rather vote
    if (cur.type === 'wyr' && /^[ab]$/i.test(t)) {
      const res = games.resolveWyr(jid, senderJid, t);
      if (res.invalid) return { handled: true, text: '❌ Reply A or B.' };
      if (res.voted) return { handled: true, text: '🗳 Already voted!' };
      return { handled: true, text: `🗳 You voted ${res.vote}. A: ${res.totalA} | B: ${res.totalB}` };
    }

    // wordgrid guess
    if (cur.type === 'wordgrid' && /^[a-z]{5}$/i.test(t)) {
      const res = games.resolveWordgrid(jid, senderJid, t);
      if (!res) return { handled: false };
      if (res.invalid) return { handled: true, text: res.text };
      if (res.over) {
        const outcome = res.won ? `🎉 Got it in ${res.tries}/6!` : `💀 Out of tries — the word was *${res.word.toUpperCase()}*.`;
        const achLine = res.achievement ? `\n\n🏆 Achievement unlocked: ${res.achievement.emoji} *${res.achievement.name}*` : '';
        return { handled: true, text: `${res.grid}\n\n${outcome}${achLine}` };
      }
      return { handled: true, text: `${res.grid}\n\n${res.triesLeft} tries left. Guess again!` };
    }

    // rps duel move
    if (cur.type === 'rps' && /^(rock|paper|scissors)$/i.test(t)) {
      const res = games.resolveRpsDuel(jid, senderJid, t);
      if (!res) return { handled: false };
      if (res.invalid) {
        if (res.notParticipant) return { handled: false }; // let other traffic through untouched
        if (res.alreadyMoved) return { handled: true, text: "You've already locked in your move — waiting on the other player." };
        return { handled: true, text: '❌ Reply rock, paper, or scissors.' };
      }
      if (res.waiting) return { handled: true, text: '✅ Move locked in — waiting on the other player...' };
      const cName = names.mentionLabel(res.challenger, jid);
      const oName = names.mentionLabel(res.opponent, jid);
      const cMove = `${{ rock: '🪨', paper: '📄', scissors: '✂️' }[res.challengerMove]} ${res.challengerMove}`;
      const oMove = `${{ rock: '🪨', paper: '📄', scissors: '✂️' }[res.opponentMove]} ${res.opponentMove}`;
      let outcome;
      if (!res.winner) outcome = "🤝 It's a tie!" + (res.wager > 0 ? ' Wager returned.' : '');
      else {
        const winnerName = res.winner === 'challenger' ? cName : oName;
        outcome = `🏆 ${winnerName} wins!${res.wager > 0 ? ` +${res.wager} ${economy.CUR}` : ''}`;
      }
      return { handled: true, text: `${cName}: ${cMove}\n${oName}: ${oMove}\n\n${outcome}` };
    }
  }

  // --- stop a game (host or anyone) ---
  if (cur && STOP_RE.test(t)) {
    games.end(jid);
    clearExpiry(jid);
    return { handled: true, text: '🛑 Game stopped.' };
  }

  // --- starting a new game (only when no game is in progress) ---
  if (!cur) {
    // rps duel: needs a target phone number, so it's parsed separately from the plain
    // keyword-only START_RE triggers below.
    const rpsMatch = t.match(/^rps\s+(\d{7,15})(?:\s+(\d+))?/i);
    if (rpsMatch) {
      const opponentJid = `${rpsMatch[1]}@s.whatsapp.net`;
      const wager = rpsMatch[2] ? parseInt(rpsMatch[2], 10) : 0;
      const res = games.startRpsDuel(jid, senderJid, opponentJid, wager);
      if (!res.ok) return { handled: true, text: `❌ ${res.error}` };
      setExpiry(jid, 120000);
      return { handled: true, text: res.text };
    }

    const type = matchStart(t);
    if (type) {
      const bal = economy.getBalance(numFromJid(senderJid));
      if (type === 'blackjack' || type === 'coinflip') {
        const bet = coinAmount(t) || 50;
        if (bal < bet) return { handled: true, text: `❌ You need ${bet} ${economy.CUR} to bet that. Balance: ${bal}.` };
        if (type === 'blackjack') {
          const r = games.startBlackjack(jid, senderJid, bet);
          setExpiry(jid, 120000);
          return { handled: true, text: r.text };
        }
        const r = games.startCoinflip(jid, senderJid, bet);
        setExpiry(jid, 60000);
        return { handled: true, text: r.text };
      }
      if (type === 'trivia') {
        const r = games.startTrivia(jid, senderJid);
        setExpiry(jid, r.ttl);
        return { handled: true, text: r.text };
      }
      if (type === 'scramble') {
        const r = games.startScramble(jid, senderJid);
        setExpiry(jid, r.ttl);
        return { handled: true, text: r.text };
      }
      if (type === 'guess') {
        const r = games.startGuess(jid, senderJid);
        setExpiry(jid, r.ttl);
        return { handled: true, text: r.text };
      }
      if (type === 'riddle') {
        const r = games.startRiddle(jid, senderJid);
        setExpiry(jid, r.ttl);
        return { handled: true, text: r.text };
      }
      if (type === 'ttt') {
        const r = games.startTtt(jid, senderJid);
        setExpiry(jid, 120000);
        return { handled: true, text: r.text };
      }
      if (type === 'hangman') {
        const r = games.startHangman(jid, senderJid);
        setExpiry(jid, 120000);
        return { handled: true, text: r.text };
      }
      if (type === 'slot') {
        const bet = coinAmount(t) || 50;
        if (economy.getBalance(numFromJid(senderJid)) < bet) return { handled: true, text: `❌ You need ${bet} ${economy.CUR}.` };
        const r = games.startSlot(jid, senderJid, bet);
        setExpiry(jid, 60000);
        return { handled: true, text: r.text };
      }
      if (type === 'quiz') {
        const r = games.startQuiz(jid, senderJid);
        setExpiry(jid, 30000);
        return { handled: true, text: r.text };
      }
      if (type === 'chain') {
        const r = games.startChain(jid, senderJid);
        setExpiry(jid, 120000);
        return { handled: true, text: r.text };
      }
      if (type === 'emoji') {
        const r = games.startEmojiGame(jid, senderJid);
        setExpiry(jid, 45000);
        return { handled: true, text: r.text };
      }
      if (type === 'wyr') {
        const r = games.startWyr(jid, senderJid);
        setExpiry(jid, 60000);
        return { handled: true, text: r.text };
      }
      if (type === 'wordgrid') {
        const r = games.startWordgrid(jid, senderJid);
        setExpiry(jid, 300000);
        return { handled: true, text: r.text };
      }
    }
    if (LEADER_RE.test(t)) {
      const lb = games.leaderboard();
      if (!lb.length) return { handled: true, text: 'No game scores yet. Play trivia, scramble, guess, or riddle to climb the board!' };
      return { handled: true, text: '*🏆 Game Leaderboard*\n' + lb.map(([id, w], i) => `${i + 1}. @${id} — ${w} wins`).join('\n') };
    }
  }

  return { handled: false };
}

// --- TTL expiry: games auto-end after their timer ---
const EXPIRY = new Map(); // chatId -> expiry timestamp

function setExpiry(chatId, ttlMs) {
  EXPIRY.set(chatId, Date.now() + ttlMs);
}
function clearExpiry(chatId) {
  EXPIRY.delete(chatId);
}
function sweepExpired(now = Date.now()) {
  const gone = [];
  for (const [chatId, at] of EXPIRY) {
    if (at <= now) {
      games.end(chatId);
      EXPIRY.delete(chatId);
      gone.push(chatId);
    }
  }
  return gone;
}

// Start a game with a TTL — used by AI tools.
function startWithTtl(jid, senderJid, type, ttlMs) {
  let r;
  switch (type) {
    case 'trivia': r = games.startTrivia(jid, senderJid); break;
    case 'scramble': r = games.startScramble(jid, senderJid); break;
    case 'guess': r = games.startGuess(jid, senderJid); break;
    case 'riddle': r = games.startRiddle(jid, senderJid); break;
    case 'ttt': r = games.startTtt(jid, senderJid); break;
    case 'hangman': r = games.startHangman(jid, senderJid); break;
    case 'slot': r = games.startSlot(jid, senderJid, 50); break;
    case 'quiz': r = games.startQuiz(jid, senderJid); break;
    case 'blackjack': r = games.startBlackjack(jid, senderJid, 50); break;
    case 'coinflip': r = games.startCoinflip(jid, senderJid, 50); break;
    default: throw new Error('Unknown game: ' + type);
  }
  setExpiry(jid, ttlMs || 30000);
  return r;
}

module.exports = { route, matchStart, sweepExpired, setExpiry, clearExpiry, startWithTtl, EXPIRY };
