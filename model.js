// Shared opponent model. Bots play from it, and the coach reads ranges from it,
// so the range the coach assumes is exactly how that bot style plays (plus its randomness).
// Nothing here ever receives another player's hidden cards: strength is computed for
// whatever two cards you pass in (a bot's own hand, or every possible hand when building a range).
import { evaluate } from './evaluator.js';
import { fullDeck, rankOf, suitOf } from './cards.js';
import { handClass } from './ranges.js';
import { outsProbability } from './odds.js';
import { STYLES, CHART } from './styles.js';

let PREFLOP_TOP = null; // class -> share of hands that are stronger

export function setPreflopData(data) {
  PREFLOP_TOP = new Map(data.hands.map((h) => [h.hand, h.top]));
}

/** 0..1, where 1 is the best starting hand. */
export function preflopStrength(cards) {
  if (!PREFLOP_TOP) throw new Error('Preflop data not loaded');
  return 1 - PREFLOP_TOP.get(handClass(cards));
}

// ---------- postflop strength ----------
const boardCache = new Map();

function boardScores(board) {
  const key = board.join(',');
  let sorted = boardCache.get(key);
  if (!sorted) {
    const used = new Set(board);
    const deck = fullDeck().filter((c) => !used.has(c));
    sorted = [];
    for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) sorted.push(evaluate([deck[i], deck[j], ...board]));
    sorted.sort((a, b) => a - b);
    if (boardCache.size > 50) boardCache.clear();
    boardCache.set(key, sorted);
  }
  return sorted;
}

function lowerBound(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; }
  return lo;
}

/** Share of all possible hands this hand beats right now on this board (ties count half). */
export function madeStrength(hole, board) {
  const sorted = boardScores(board);
  const s = evaluate([...hole, ...board]);
  const below = lowerBound(sorted, s);
  const equal = lowerBound(sorted, s + 1) - below;
  return (below + (equal - 1) / 2) / (sorted.length - 1);
}

function hasStraight(mask) {
  const ext = (mask << 1) | ((mask >> 12) & 1);
  for (let top = 13; top >= 4; top--) if (((ext >> (top - 4)) & 0x1f) === 0x1f) return true;
  return false;
}

/** Draws that use at least one hole card. Returns outs (approximate, overlap removed). */
export function draws(hole, board) {
  if (board.length >= 5) return { flush: false, straight: 0, outs: 0 };
  const all = [...hole, ...board];
  let flush = false;
  for (let s = 0; s < 4; s++) {
    const n = all.filter((c) => suitOf(c) === s).length;
    if (n === 4 && hole.some((c) => suitOf(c) === s)) flush = true;
  }
  const mask = all.reduce((m, c) => m | (1 << rankOf(c)), 0);
  const boardMask = board.reduce((m, c) => m | (1 << rankOf(c)), 0);
  let straight = 0;
  if (!hasStraight(mask)) {
    for (let r = 0; r < 13; r++) {
      if (mask & (1 << r)) continue;
      if (hasStraight(mask | (1 << r)) && !hasStraight(boardMask | (1 << r))) straight++;
    }
  }
  const madeFlush = [0, 1, 2, 3].some((s) => all.filter((c) => suitOf(c) === s).length >= 5);
  if (madeFlush) flush = false;
  let outs = (flush ? 9 : 0) + Math.min(straight, 2) * 4;
  if (flush && straight) outs -= 2;
  return { flush, straight: Math.min(straight, 2), outs };
}

/**
 * Overall strength 0..1 used for decisions: how the hand ranks now, lifted by its draws.
 * Preflop it is the chart rank.
 */
export function strength(hole, board) {
  if (board.length === 0) return preflopStrength(hole);
  const made = madeStrength(hole, board);
  const d = draws(hole, board);
  if (!d.outs) return made;
  const toCome = board.length === 3 ? 2 : 1;
  const hit = outsProbability(d.outs, 52 - 2 - board.length, toCome);
  return Math.max(made, made * (1 - hit) + 0.92 * hit);
}

// ---------- decisions ----------
const sig = (x) => 1 / (1 + Math.exp(-x));
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/**
 * Describe the spot from public information only.
 * @param {object} view  Hand.viewFor(seat) or an equivalent snapshot
 */
export function spotFromView(view, seat = view.seat, canRaise) {
  const me = view.players[seat];
  const toCall = Math.max(0, Math.min(view.currentBet - me.committed, me.stack));
  const streetLog = view.log.filter((e) => e.street === view.street && (e.type === 'bet' || e.type === 'raise'));
  const raises = streetLog.length; // bets and raises so far this street
  const limpers = view.street === 'preflop' && raises === 0 ? view.log.filter((e) => e.street === 'preflop' && e.type === 'call').length : 0;
  const pot = view.pot;
  return {
    street: view.street,
    position: me.position,
    toCall,
    pot,
    required: toCall > 0 ? toCall / (pot + toCall) : 0,
    raises,
    limpers,
    isBB: me.position === 'BB',
    stack: me.stack,
    canRaise: canRaise ?? (view.seat === seat && view.legal ? !!(view.legal.raise || view.legal.bet) : true),
    activeOpponents: view.players.filter((p) => p.seat !== seat && !p.folded).length,
  };
}

/**
 * Probability of each kind of action for a hand of strength s.
 * @returns {{fold:number, passive:number, aggressive:number}} passive = check or call; aggressive = bet or raise
 */
export function actionProbs(styleName, spot, s, outs = 0) {
  const st = STYLES[styleName];
  let fold = 0, aggressive = 0;
  if (spot.street === 'preflop') {
    const open = (CHART.open[spot.position] ?? 0.2) * st.width;
    if (spot.raises === 0) {
      const play = Math.min(open, 0.95);
      const raiseP = sig((s - (1 - play * (st.raiseShare ?? 1))) / 0.02);
      const playP = sig((s - (1 - play)) / 0.02);
      // Passive and loose styles just call with part of their range, and a little beyond it.
      const limpP = Math.max(0, playP - raiseP) + (1 - playP) * st.limp * sig((s - (1 - Math.min(play * 1.4, 0.95))) / 0.02);
      aggressive = raiseP;
      fold = spot.toCall === 0 ? 0 : 1 - raiseP - limpP; // big blind checks for free
    } else {
      const shrink = spot.raises >= 2 ? 0.3 : 1;
      const tb = CHART.threeBet * st.aggression * shrink;
      const callW = (CHART.flat * st.width + (spot.isBB ? CHART.bbDefendExtra * st.width : 0)) * shrink;
      // Bigger raises shrink calling ranges a little.
      const priceAdj = Math.max(0.6, 1 - Math.max(0, spot.required - 0.3));
      const contP = sig((s - (1 - Math.min(tb + callW * priceAdj, 0.95))) / 0.02);
      const tbP = sig((s - (1 - tb)) / 0.012);
      aggressive = Math.min(contP, tbP);
      fold = 1 - contP;
    }
  } else if (spot.toCall === 0) {
    const value = sig((s - st.valueBar) / 0.05);
    const bluff = st.bluff * (s < 0.45 ? 1 : 0.3) * (outs >= 8 ? 2.2 : 1);
    aggressive = clamp01(value + (1 - value) * bluff);
  } else {
    const bar = st.callBase + st.callSlope * spot.required;
    const cont = sig((s - bar) / 0.05);
    const raise = cont * sig((s - st.raiseBar) / 0.04) + (outs >= 8 ? st.semibluff * cont : 0);
    aggressive = Math.min(cont, raise);
    fold = 1 - cont;
  }
  if (!spot.canRaise) aggressive = 0;
  fold = clamp01(fold);
  aggressive = clamp01(Math.min(aggressive, 1 - fold));
  return { fold, passive: 1 - fold - aggressive, aggressive };
}

/** Bet or raise size ("to" amount for this street) by style. Sizes never depend on hand strength. */
export function chooseSize(styleName, view, seat, rng = Math.random) {
  const st = STYLES[styleName];
  const me = view.players[seat];
  const legal = view.legal;
  const range = legal.raise || legal.bet;
  const bb = view.bb;
  let to;
  if (view.street === 'preflop') {
    const raises = view.log.filter((e) => e.street === 'preflop' && e.type === 'raise').length;
    if (raises === 0) {
      const limpers = view.log.filter((e) => e.street === 'preflop' && e.type === 'call').length;
      to = Math.round((st.openSize + limpers) * bb);
    } else {
      const inPos = ['BTN', 'CO'].includes(me.position);
      to = Math.round(view.currentBet * (raises === 1 ? (inPos ? 3 : 3.6) : 2.3));
    }
  } else {
    const potAfterCall = view.pot + (view.currentBet - me.committed);
    const frac = st.betFrac * (0.85 + 0.3 * rng());
    to = view.currentBet === 0 ? Math.round(view.pot * frac) : Math.round(view.currentBet + potAfterCall * frac);
  }
  // Effective stack: no point betting more than the deepest opponent still in can match.
  const others = view.players.filter((p) => p.seat !== seat && !p.folded);
  const effMax = Math.min(range.max, Math.max(...others.map((p) => p.committed + p.stack)));
  if (to > effMax * 0.6) to = effMax; // committing most of the effective stack: just go all-in
  return Math.max(range.min, Math.min(range.max, to));
}

export { STYLES, CHART };
