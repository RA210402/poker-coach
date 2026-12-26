// Tracks what each opponent can hold, from their style and their public actions only.
// Every one of the 1326 starting combos starts with weight 1. Each action multiplies a combo's
// weight by the chance that style would have taken that action with that hand (Bayes' rule).
import { strength, draws, actionProbs } from './model.js';

export const ALL_COMBOS = (() => {
  const out = [];
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) out.push([b, a]);
  return out;
})();

export const kindOf = (type) => (type === 'fold' ? 'fold' : type === 'bet' || type === 'raise' ? 'aggressive' : 'passive');

/** Re-weight a range for one observed action. Returns a new Float64Array. */
export function applyAction(weights, style, spot, board, kind) {
  const out = new Float64Array(weights.length);
  const onBoard = new Set(board);
  for (let i = 0; i < ALL_COMBOS.length; i++) {
    const w = weights[i];
    if (w < 1e-6) continue;
    const c = ALL_COMBOS[i];
    if (onBoard.has(c[0]) || onBoard.has(c[1])) continue;
    const s = strength(c, board);
    const outs = board.length ? draws(c, board).outs : 0;
    out[i] = w * actionProbs(style, spot, s, outs)[kind];
  }
  return out;
}

export class RangeTracker {
  constructor() {
    this.ranges = new Map(); // seat -> {style, weights, history: [{spot, board, kind}]}
  }

  reset(seats) {
    this.ranges.clear();
    for (const { seat, style } of seats) this.ranges.set(seat, { style, weights: new Float64Array(ALL_COMBOS.length).fill(1), history: [] });
  }

  observe(seat, spot, board, type) {
    const r = this.ranges.get(seat);
    if (!r) return;
    const kind = kindOf(type);
    if (kind === 'fold') return; // folded players leave the hand; their range no longer matters
    r.history.push({ spot, board: board.slice(), kind });
    r.weights = applyAction(r.weights, r.style, spot, board, kind);
  }

  /** The same actions, read as if a different style had made them (for "what would change"). */
  replayAs(seat, style) {
    const r = this.ranges.get(seat);
    let w = new Float64Array(ALL_COMBOS.length).fill(1);
    for (const h of r.history) w = applyAction(w, style, h.spot, h.board, h.kind);
    return w;
  }

  /** Weighted combo list, without cards the hero can see (their own and the board). */
  combos(seat, dead = [], weights = this.ranges.get(seat).weights) {
    const d = new Set(dead);
    const out = [];
    const max = Math.max(...weights);
    if (max <= 0) return out;
    for (let i = 0; i < ALL_COMBOS.length; i++) {
      const w = weights[i] / max;
      const c = ALL_COMBOS[i];
      if (w > 0.002 && !d.has(c[0]) && !d.has(c[1])) out.push({ cards: c, weight: w });
    }
    return out;
  }
}
