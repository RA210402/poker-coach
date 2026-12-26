// Best-hand evaluator for 5, 6 or 7 cards. Returns a single number: higher is better,
// equal numbers tie. category = score >> 20.
import { rankOf, suitOf, RANKS } from './cards.js';

export const CATEGORIES = [
  'High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight',
  'Flush', 'Full house', 'Four of a kind', 'Straight flush',
];
export const CAT = {
  HIGH: 0, PAIR: 1, TWO_PAIR: 2, TRIPS: 3, STRAIGHT: 4,
  FLUSH: 5, FULL_HOUSE: 6, QUADS: 7, STRAIGHT_FLUSH: 8,
};

function pack(cat, ranks) {
  let s = cat;
  for (let i = 0; i < 5; i++) s = (s << 4) | (ranks[i] ?? 0);
  return s;
}

// Highest straight in a 13-bit rank mask; returns top rank or -1. Ace also plays low.
function straightHigh(mask) {
  const ext = (mask << 1) | ((mask >> 12) & 1); // bit 0 = ace-low
  for (let top = 13; top >= 4; top--) {
    if (((ext >> (top - 4)) & 0x1f) === 0x1f) return top - 1;
  }
  return -1;
}

export function evaluate(cards) {
  const n = cards.length;
  if (n < 5 || n > 7) throw new Error('evaluate needs 5 to 7 cards');
  const counts = new Array(13).fill(0);
  const suitMasks = [0, 0, 0, 0];
  const suitCounts = [0, 0, 0, 0];
  let mask = 0;
  for (let i = 0; i < n; i++) {
    const r = rankOf(cards[i]);
    const s = suitOf(cards[i]);
    counts[r]++;
    suitMasks[s] |= 1 << r;
    suitCounts[s]++;
    mask |= 1 << r;
  }

  let flushSuit = -1;
  for (let s = 0; s < 4; s++) if (suitCounts[s] >= 5) flushSuit = s;
  if (flushSuit >= 0) {
    const sf = straightHigh(suitMasks[flushSuit]);
    if (sf >= 0) return pack(CAT.STRAIGHT_FLUSH, [sf]);
  }

  let quad = -1, trips = [], pairs = [], singles = [];
  for (let r = 12; r >= 0; r--) {
    if (counts[r] === 4) quad = r;
    else if (counts[r] === 3) trips.push(r);
    else if (counts[r] === 2) pairs.push(r);
    else if (counts[r] === 1) singles.push(r);
  }

  if (quad >= 0) {
    let kicker = -1;
    for (let r = 12; r >= 0; r--) if (r !== quad && counts[r] > 0) { kicker = r; break; }
    return pack(CAT.QUADS, [quad, kicker]);
  }
  if (trips.length >= 2) return pack(CAT.FULL_HOUSE, [trips[0], trips[1]]);
  if (trips.length === 1 && pairs.length >= 1) return pack(CAT.FULL_HOUSE, [trips[0], pairs[0]]);

  if (flushSuit >= 0) {
    const top = [];
    for (let r = 12; r >= 0 && top.length < 5; r--) if (suitMasks[flushSuit] & (1 << r)) top.push(r);
    return pack(CAT.FLUSH, top);
  }
  const st = straightHigh(mask);
  if (st >= 0) return pack(CAT.STRAIGHT, [st]);

  if (trips.length === 1) return pack(CAT.TRIPS, [trips[0], ...singles.slice(0, 2)]);
  if (pairs.length >= 2) {
    // A third pair's rank can be the kicker.
    let kicker = -1;
    for (let r = 12; r >= 0; r--) {
      if (r !== pairs[0] && r !== pairs[1] && counts[r] > 0) { kicker = r; break; }
    }
    return pack(CAT.TWO_PAIR, [pairs[0], pairs[1], kicker]);
  }
  if (pairs.length === 1) return pack(CAT.PAIR, [pairs[0], ...singles.slice(0, 3)]);
  return pack(CAT.HIGH, singles.slice(0, 5));
}

export const categoryOf = (score) => score >> 20;

const RANK_NAMES = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
const PLURAL = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

export function describe(score) {
  const cat = categoryOf(score);
  const r = [16, 12, 8, 4, 0].map((sh) => (score >> sh) & 0xf);
  switch (cat) {
    case CAT.STRAIGHT_FLUSH: return r[0] === 12 ? 'Royal flush' : `Straight flush, ${RANK_NAMES[r[0]]} high`;
    case CAT.QUADS: return `Four ${PLURAL[r[0]]}`;
    case CAT.FULL_HOUSE: return `Full house, ${PLURAL[r[0]]} full of ${PLURAL[r[1]]}`;
    case CAT.FLUSH: return `Flush, ${RANK_NAMES[r[0]]} high`;
    case CAT.STRAIGHT: return `Straight, ${RANK_NAMES[r[0]]} high`;
    case CAT.TRIPS: return `Three ${PLURAL[r[0]]}`;
    case CAT.TWO_PAIR: return `Two pair, ${PLURAL[r[0]]} and ${PLURAL[r[1]]}`;
    case CAT.PAIR: return `Pair of ${PLURAL[r[0]]}`;
    default: return `${RANK_NAMES[r[0]]} high`;
  }
}

export { RANKS };
