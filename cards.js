// Cards are integers 0..51: rank = card >> 2 (0 = deuce .. 12 = ace), suit = card & 3.
export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';
export const SUIT_SYMBOLS = { c: '♣', d: '♦', h: '♥', s: '♠' };

export const rankOf = (card) => card >> 2;
export const suitOf = (card) => card & 3;
export const makeCard = (rank, suit) => (rank << 2) | suit;

export function parseCard(str) {
  if (typeof str === 'number') return str;
  const r = RANKS.indexOf(str[0].toUpperCase());
  const s = SUITS.indexOf(str[1].toLowerCase());
  if (r < 0 || s < 0 || str.length !== 2) throw new Error(`Bad card: ${str}`);
  return makeCard(r, s);
}

export function parseCards(input) {
  if (Array.isArray(input)) return input.map(parseCard);
  const s = input.replace(/[\s,]/g, '');
  const out = [];
  for (let i = 0; i < s.length; i += 2) out.push(parseCard(s.slice(i, i + 2)));
  return out;
}

export const cardToString = (card) => RANKS[rankOf(card)] + SUITS[suitOf(card)];
export const cardsToString = (cards) => cards.map(cardToString).join(' ');
export const prettyCard = (card) => RANKS[rankOf(card)].replace('T', '10') + SUIT_SYMBOLS[SUITS[suitOf(card)]];

export function fullDeck() {
  return Array.from({ length: 52 }, (_, i) => i);
}

// Small, fast seeded PRNG so hands can be replayed and tests are repeatable.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
