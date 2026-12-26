// Bots decide from Hand.viewFor(seat) only: their own two cards plus public information.
import { strength, draws, spotFromView, actionProbs, chooseSize } from './model.js';

export function botDecide(view, styleName, rng = Math.random) {
  const me = view.players[view.seat];
  const legal = view.legal;
  if (!legal) throw new Error('Not this bot\'s turn');
  const s = strength(me.hole, view.board);
  const outs = view.board.length ? draws(me.hole, view.board).outs : 0;
  const p = actionProbs(styleName, spotFromView(view), s, outs);
  const x = rng();
  if (x < p.fold && legal.fold) return { type: 'fold' };
  if (x < p.fold + p.aggressive && (legal.raise || legal.bet)) {
    return { type: legal.raise ? 'raise' : 'bet', amount: chooseSize(styleName, view, view.seat, rng) };
  }
  return legal.check ? { type: 'check' } : { type: 'call' };
}
