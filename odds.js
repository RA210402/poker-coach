// Pot odds, expected value, outs and equity. Every number the coach shows comes from here.
import { fullDeck, mulberry32, parseCards } from './cards.js';
import { evaluate } from './evaluator.js';
import { toCombos, removeDead } from './ranges.js';

/**
 * Pot odds for a call.
 * @param {number} toCall  chips you must put in
 * @param {number} pot     everything already in the middle, including the bet you face
 * @returns {{required:number, payout:number, ratio:string}} required = break-even equity
 */
export function potOdds(toCall, pot) {
  if (toCall <= 0) return { required: 0, payout: pot, ratio: 'free' };
  const required = toCall / (pot + toCall);
  return { required, payout: pot + toCall, ratio: `${round(pot / toCall, 2)} to 1` };
}

/** Expected chips from calling once, ignoring later betting. */
export const callEV = (equity, toCall, pot) => equity * (pot + toCall) - toCall;

/** Extra chips you must win later, on average when you hit, for a call to break even. */
export function impliedOddsNeeded(equity, toCall, pot) {
  if (equity <= 0) return Infinity;
  return Math.max(0, toCall / equity - (pot + toCall));
}

/** How often a pure bluff of `bet` into `pot` must work to break even. */
export const bluffBreakEven = (bet, pot) => bet / (pot + bet);

/** Minimum share of hands a defender should continue with so a bluff can't auto-profit. */
export const minimumDefence = (bet, pot) => pot / (pot + bet);

/** Exact chance to hit at least one of `outs` among `unseen` cards with `cardsToCome` cards. */
export function outsProbability(outs, unseen, cardsToCome) {
  let miss = 1;
  for (let i = 0; i < cardsToCome; i++) miss *= (unseen - outs - i) / (unseen - i);
  return 1 - miss;
}

/** The quick table rule: outs × 2 for one card, × 4 for two (as a fraction). */
export const ruleOf2And4 = (outs, cardsToCome) => (outs * (cardsToCome === 2 ? 4 : 2)) / 100;

/**
 * Cards that put hero ahead of at least `threshold` of villain's range after the next card,
 * counting only hands made by then (no further draws).
 * @returns {{outs:number[], aheadNow:number}}
 */
export function outsVsRange(hole, board, range, threshold = 0.5) {
  hole = parseCards(hole);
  board = parseCards(board);
  const combos = removeDead(toCombos(range), [...hole, ...board]);
  const used = new Set([...hole, ...board]);
  const share = (b) => {
    const live = removeDead(combos, b);
    const hs = evaluate([...hole, ...b]);
    let w = 0, tot = 0;
    for (const c of live) {
      const vs = evaluate([...c.cards, ...b]);
      w += c.weight * (hs > vs ? 1 : hs === vs ? 0.5 : 0);
      tot += c.weight;
    }
    return tot ? w / tot : 0;
  };
  const aheadNow = share(board);
  const outs = fullDeck().filter((c) => !used.has(c) && share([...board, c]) >= threshold);
  return { outs, aheadNow };
}

function combinations(arr, k, fn, start = 0, acc = []) {
  if (acc.length === k) return fn(acc);
  for (let i = start; i <= arr.length - (k - acc.length); i++) {
    acc.push(arr[i]);
    combinations(arr, k, fn, i + 1, acc);
    acc.pop();
  }
}

function pickWeighted(combos, totalWeight, rng) {
  let x = rng() * totalWeight;
  for (const c of combos) {
    x -= c.weight;
    if (x <= 0) return c;
  }
  return combos[combos.length - 1];
}

/**
 * Hero's equity against one or more opponent ranges.
 * Exact enumeration when the work is small (always on turn and river heads-up, usually on the flop);
 * otherwise a seeded Monte Carlo simulation.
 * @param {string|number[]} hero
 * @param {string|number[]} board  0, 3, 4 or 5 cards
 * @param {Array} ranges  one entry per opponent: range string, combo list, or hand
 * @returns {{equity:number, win:number, tie:number, lose:number, samples:number, method:string, stderr:number}}
 */
export function equity(hero, board, ranges, { iterations = 20000, seed = 12345, exactLimit = 400000 } = {}) {
  hero = parseCards(hero);
  board = parseCards(board);
  if (!Array.isArray(ranges) || (ranges.length === 2 && typeof ranges[0] === 'string' && /^[2-9TJQKA][cdhs]$/i.test(ranges[0]))) ranges = [ranges];
  const dead = [...hero, ...board];
  const villains = ranges.map((r) => removeDead(toCombos(r), dead));
  if (villains.some((v) => v.length === 0)) throw new Error('An opponent range has no possible hands');
  const toCome = 5 - board.length;

  const tally = { eq: 0, win: 0, tie: 0, n: 0, sumSq: 0 };
  const record = (finalBoard, villainHands, weight) => {
    const hs = evaluate([...hero, ...finalBoard]);
    let best = -1, nBest = 0;
    for (const h of villainHands) {
      const s = evaluate([...h, ...finalBoard]);
      if (s > best) { best = s; nBest = 1; } else if (s === best) nBest++;
    }
    let share = 0;
    if (hs > best) { share = 1; tally.win += weight; }
    else if (hs === best) { share = 1 / (nBest + 1); tally.tie += weight; }
    tally.eq += share * weight;
    tally.sumSq += share * share * weight;
    tally.n += weight;
  };

  const runouts = toCome === 0 ? 1 : binom(52 - dead.length - 2, toCome);
  if (villains.length === 1 && villains[0].length * runouts <= exactLimit) {
    const deck = fullDeck();
    for (const c of villains[0]) {
      const used = new Set([...dead, ...c.cards]);
      const rest = deck.filter((x) => !used.has(x));
      if (toCome === 0) record(board, [c.cards], c.weight);
      else combinations(rest, toCome, (extra) => record([...board, ...extra], [c.cards], c.weight / runouts));
    }
    return finish(tally, 'exact');
  }

  const rng = mulberry32(seed);
  const weights = villains.map((v) => v.reduce((s, c) => s + c.weight, 0));
  const deck = fullDeck().filter((c) => !dead.includes(c));
  let done = 0, attempts = 0;
  while (done < iterations) {
    if (++attempts > iterations * 50) throw new Error('Ranges overlap too much to sample');
    const used = new Set();
    const hands = [];
    let ok = true;
    for (let i = 0; i < villains.length; i++) {
      const c = pickWeighted(villains[i], weights[i], rng);
      if (used.has(c.cards[0]) || used.has(c.cards[1])) { ok = false; break; }
      used.add(c.cards[0]); used.add(c.cards[1]);
      hands.push(c.cards);
    }
    if (!ok) continue;
    const extra = [];
    while (extra.length < toCome) {
      const x = deck[Math.floor(rng() * deck.length)];
      if (!used.has(x)) { used.add(x); extra.push(x); }
    }
    record([...board, ...extra], hands, 1);
    done++;
  }
  return finish(tally, 'monte-carlo');
}

function finish(t, method) {
  const equity = t.eq / t.n;
  const variance = Math.max(0, t.sumSq / t.n - equity * equity);
  return {
    equity,
    win: t.win / t.n,
    tie: t.tie / t.n,
    lose: 1 - t.win / t.n - t.tie / t.n,
    samples: method === 'exact' ? null : t.n,
    stderr: method === 'exact' ? 0 : Math.sqrt(variance / t.n),
    method,
  };
}

function binom(n, k) {
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}

export const round = (x, dp = 1) => Math.round(x * 10 ** dp) / 10 ** dp;
export const pct = (x, dp = 1) => `${round(x * 100, dp)}%`;
