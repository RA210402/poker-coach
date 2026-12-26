// Range notation, e.g. "22+, A2s+, KTs+, QJo, T9s-76s, AhKh, AKo:0.5"
import { RANKS, makeCard, rankOf, suitOf, parseCards } from './cards.js';

const ri = (ch) => {
  const r = RANKS.indexOf(ch.toUpperCase());
  if (r < 0) throw new Error(`Bad rank ${ch}`);
  return r;
};

/** All combos of a hand class. hi >= lo; type 'p' pair, 's' suited, 'o' offsuit. */
export function classCombos(hi, lo, type) {
  const out = [];
  if (type === 'p') {
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) out.push([makeCard(hi, a), makeCard(hi, b)]);
  } else if (type === 's') {
    for (let s = 0; s < 4; s++) out.push([makeCard(hi, s), makeCard(lo, s)]);
  } else {
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if (a !== b) out.push([makeCard(hi, a), makeCard(lo, b)]);
  }
  return out;
}

/** "AKs" style label for two hole cards. */
export function handClass(cards) {
  const [a, b] = cards;
  let hi = rankOf(a), lo = rankOf(b);
  if (lo > hi) [hi, lo] = [lo, hi];
  if (hi === lo) return RANKS[hi] + RANKS[lo];
  return RANKS[hi] + RANKS[lo] + (suitOf(a) === suitOf(b) ? 's' : 'o');
}

function parseClass(tok) {
  // Returns {hi, lo, types[]}
  const m = /^([2-9TJQKA])([2-9TJQKA])([so])?$/i.exec(tok);
  if (!m) throw new Error(`Bad hand class "${tok}"`);
  let hi = ri(m[1]), lo = ri(m[2]);
  if (lo > hi) [hi, lo] = [lo, hi];
  if (hi === lo) {
    if (m[3]) throw new Error(`Pairs cannot be suited or offsuit: ${tok}`);
    return { hi, lo, types: ['p'] };
  }
  const t = m[3]?.toLowerCase();
  return { hi, lo, types: t ? [t] : ['s', 'o'] };
}

function expandToken(tok) {
  // Specific combo like "AhKh"
  if (/^([2-9TJQKA][cdhs]){2}$/i.test(tok)) return [parseCards(tok)];
  const classes = [];
  if (tok.endsWith('+')) {
    const c = parseClass(tok.slice(0, -1));
    if (c.types[0] === 'p') for (let r = c.hi; r <= 12; r++) classes.push({ hi: r, lo: r, types: ['p'] });
    else for (let lo = c.lo; lo < c.hi; lo++) classes.push({ hi: c.hi, lo, types: c.types });
  } else if (tok.includes('-')) {
    const [a, b] = tok.split('-').map(parseClass);
    if (a.types[0] === 'p' && b.types[0] === 'p') {
      for (let r = Math.min(a.hi, b.hi); r <= Math.max(a.hi, b.hi); r++) classes.push({ hi: r, lo: r, types: ['p'] });
    } else if (a.hi === b.hi && a.types.join() === b.types.join()) {
      for (let lo = Math.min(a.lo, b.lo); lo <= Math.max(a.lo, b.lo); lo++) classes.push({ hi: a.hi, lo, types: a.types });
    } else if (a.hi - a.lo === b.hi - b.lo && a.types.join() === b.types.join()) {
      // Connectors with the same gap, e.g. T9s-76s
      for (let hi = Math.min(a.hi, b.hi); hi <= Math.max(a.hi, b.hi); hi++) classes.push({ hi, lo: hi - (a.hi - a.lo), types: a.types });
    } else throw new Error(`Cannot read range "${tok}"`);
  } else classes.push(parseClass(tok));
  return classes.flatMap((c) => c.types.flatMap((t) => classCombos(c.hi, c.lo, t)));
}

/**
 * Parse a range into weighted combos. Later duplicates override earlier weights.
 * @returns {{cards:number[], weight:number}[]}
 */
export function parseRange(text) {
  const byKey = new Map();
  for (const raw of text.split(',').map((t) => t.trim()).filter(Boolean)) {
    const [tok, w] = raw.split(':');
    const weight = w === undefined ? 1 : Number(w);
    if (!(weight >= 0 && weight <= 1)) throw new Error(`Bad weight in "${raw}"`);
    for (const cards of expandToken(tok.trim())) {
      const key = cards.slice().sort((a, b) => a - b).join(',');
      byKey.set(key, { cards, weight });
    }
  }
  return [...byKey.values()].filter((c) => c.weight > 0);
}

/** Accepts a range string, combo list, or a single hand like "AsKd" / ['As','Kd']. */
export function toCombos(input) {
  if (typeof input === 'string') {
    if (/^([2-9TJQKA][cdhs]){2}$/i.test(input.replace(/\s/g, ''))) return [{ cards: parseCards(input), weight: 1 }];
    return parseRange(input);
  }
  if (Array.isArray(input) && (typeof input[0] === 'string' || typeof input[0] === 'number') && input.length === 2) {
    return [{ cards: parseCards(input), weight: 1 }];
  }
  return input;
}

/** Remove combos that use a known card. */
export function removeDead(combos, dead) {
  const d = new Set(dead);
  return combos.filter((c) => !d.has(c.cards[0]) && !d.has(c.cards[1]));
}

export function comboCount(combos) {
  return combos.reduce((s, c) => s + c.weight, 0);
}

/** Share of all 1326 starting combos. */
export const rangePercent = (combos) => comboCount(combos) / 1326;
