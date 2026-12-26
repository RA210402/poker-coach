// The coach. Works only from what the hero could know at the moment of the decision:
// their own cards, the board, the betting, and each opponent's visible style.
// Every number shown comes from the engine; the text below only reports it.
import { equity, potOdds, callEV, impliedOddsNeeded, outsProbability, bluffBreakEven } from './odds.js';
import { evaluate, categoryOf, CAT } from './evaluator.js';
import { handClass } from './ranges.js';
import { strength, draws, actionProbs, preflopStrength, STYLES, CHART } from './model.js';

const ITER = { mainPre: 6000, mainPost: 8000, size: 2500 };

// ---------- formatting ----------
export const bbStr = (chips, bb) => {
  const x = Math.round((chips / bb) * 10) / 10;
  return `${Object.is(x, -0) ? 0 : x} BB`;
};
export const pctStr = (x, dp = 0) => {
  const v = Math.round(x * 100 * 10 ** dp) / 10 ** dp;
  return `${v}%`;
};

// ---------- reasons the player can tap ----------
export const REASONS = {
  price: 'The price is right',
  draw: 'I have a draw',
  strong: 'My hand is strong',
  bluff: 'They might be bluffing',
  implied: "I'll win more if I hit",
  position: 'I have position',
  value: 'Worse hands will call',
  foldeq: 'They will fold',
  protect: 'Protect against draws',
  potcontrol: 'Keep the pot small',
  trap: 'Trap: let them bet',
  invested: "I've already put chips in",
  gut: 'Gut feeling',
  tilt: 'Win back losses',
};
export function reasonsFor(facingBet) {
  return facingBet
    ? ['price', 'draw', 'strong', 'bluff', 'implied', 'position', 'foldeq', 'invested', 'gut', 'tilt']
    : ['value', 'foldeq', 'strong', 'draw', 'protect', 'potcontrol', 'trap', 'position', 'gut', 'tilt'];
}

// ---------- helpers ----------
function activeOrder(view) {
  // Seats still in the hand, in post-flop acting order (first left of the button).
  const out = [];
  for (let i = 1; i <= view.players.length; i++) {
    const p = view.players[(view.button + i) % view.players.length];
    if (!p.folded) out.push(p.seat);
  }
  return out;
}

export function inPosition(view, seat) {
  const order = activeOrder(view).filter((s) => !view.players[s].allIn || s === seat);
  return order[order.length - 1] === seat;
}

/** Plain description of a weighted range: size and what it is made of on this board. */
export function describeRange(combos, board, dead = board) {
  const total = combos.reduce((s, c) => s + c.weight, 0);
  const deadSet = new Set(dead);
  const available = new Map();
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) {
    if (deadSet.has(a) || deadSet.has(b)) continue;
    const k = handClass([a, b]);
    available.set(k, (available.get(k) ?? 0) + 1);
  }
  let possible = 0;
  for (const v of available.values()) possible += v;
  const byClass = new Map();
  for (const c of combos) {
    const k = handClass(c.cards);
    byClass.set(k, (byClass.get(k) ?? 0) + c.weight);
  }
  const classes = [...byClass.entries()]
    .map(([k, w]) => ({ k, share: w / (available.get(k) || 1), top: preflopStrength(handLike(k)) }))
    .filter((x) => x.share >= 0.3)
    .sort((a, b) => b.top - a.top);
  const shown = classes.slice(0, 14).map((x) => (x.share < 0.75 ? `${x.k} (some)` : x.k));
  const untouched = total >= possible * 0.97;
  const text = untouched ? "Any two cards: they haven't acted yet." : shown.join(', ') + (classes.length > 14 ? `, +${classes.length - 14} more` : '');
  let mix = null;
  if (board.length >= 3) {
    let strong = 0, pair = 0, drawW = 0, air = 0;
    for (const c of combos) {
      const cat = categoryOf(evaluate([...c.cards, ...board]));
      const d = draws(c.cards, board);
      const boardCat = board.length >= 5 ? categoryOf(evaluate(board)) : -1;
      if (cat >= CAT.TWO_PAIR && cat > boardCat) strong += c.weight;
      else if (cat === CAT.PAIR || (cat === CAT.TWO_PAIR && cat <= boardCat)) pair += c.weight;
      else if (d.outs >= 8) drawW += c.weight;
      else air += c.weight;
    }
    mix = { strong: strong / total, pair: pair / total, draw: drawW / total, air: air / total };
  }
  return { combos: Math.round(total * 10) / 10, percent: total / 1326, text, mix };
}

function handLike(k) {
  // Two cards standing for a hand class, for preflop strength lookups.
  const R = '23456789TJQKA';
  const hi = R.indexOf(k[0]), lo = R.indexOf(k[1]);
  const suited = k[2] === 's';
  return [hi * 4 + 3, lo * 4 + (suited ? 3 : 2)];
}

/** How each opponent responds to a bet or raise to `to`: fold share and continuing range. */
function responses(A, to) {
  const { view, heroSeat } = A;
  const me = view.players[heroSeat];
  const X = to - me.committed;
  return A.opponents.map((o) => {
    if (o.allIn) return { o, pf: 0, pr: 0, cont: o.combos, C: 0 };
    const C = Math.min(to - o.committed, o.stack);
    const pot = view.pot + X;
    const spot = {
      street: view.street, position: o.position, toCall: C, pot,
      required: C / (pot + C), raises: A.raisesThisStreet + 1, limpers: 0,
      isBB: o.position === 'BB', stack: o.stack, canRaise: true,
    };
    let fw = 0, rw = 0, tw = 0;
    const cont = [];
    o.combos.forEach((c, i) => {
      const p = actionProbs(o.style, spot, o.strengths[i], o.outs[i]);
      fw += c.weight * p.fold;
      rw += c.weight * p.aggressive;
      tw += c.weight;
      const cw = c.weight * p.passive;
      if (cw > 1e-4) cont.push({ cards: c.cards, weight: cw });
    });
    return { o, pf: tw ? fw / tw : 0, pr: tw ? rw / tw : 0, cont, C };
  });
}

function evAggressive(A, to, iterations = ITER.size) {
  const { view, heroSeat, hole, board, R } = A;
  const me = view.players[heroSeat];
  const X = to - me.committed;
  const res = responses(A, to);
  const pfAll = res.reduce((p, r) => p * r.pf, 1);
  const main = res.reduce((a, b) => ((1 - b.pf) > (1 - a.pf) ? b : a));
  let eqC = 0;
  if (main.cont.length) eqC = equity(hole, board, [main.cont], { iterations, seed: 7, exactLimit: 60000 }).equity;
  // When they don't all fold: the likeliest opponent to continue either calls, or re-raises.
  // A re-raise is counted as you folding (losing what you put in). That's cautious, never flattering.
  const notFold = 1 - pfAll;
  const contShare = 1 - main.pf;
  const raiseShare = contShare > 0 ? Math.min(1, main.pr / contShare) : 0;
  const ev = pfAll * view.pot + notFold * ((1 - raiseShare) * (eqC * R * (view.pot + X + main.C) - X) - raiseShare * X);
  return { ev, foldEq: pfAll, raiseBack: notFold * raiseShare, eqWhenCalled: eqC, villain: main.o, callAmount: main.C, invest: X };
}

// ---------- analysis ----------
/**
 * @param {object} ctx
 * @param {object} ctx.view        Hand.viewFor(heroSeat) at the decision
 * @param {number} ctx.heroSeat
 * @param {object} ctx.tracker     RangeTracker for this hand
 * @param {Object<number,string>} ctx.styles  seat -> style name (public)
 */
export function analyse(ctx) {
  const { view, heroSeat, tracker, styles } = ctx;
  const me = view.players[heroSeat];
  const hole = me.hole;
  const board = view.board;
  const legal = view.legal;
  const bb = view.bb;
  const dead = [...hole, ...board];
  const street = view.street;
  const ip = inPosition(view, heroSeat);
  const R = street === 'preflop' ? (ip ? CHART.realisation.inPosition : CHART.realisation.outOfPosition) : 1;
  const raisesThisStreet = view.log.filter((e) => e.street === street && (e.type === 'bet' || e.type === 'raise')).length;

  const opponents = view.players
    .filter((p) => p.seat !== heroSeat && !p.folded)
    .map((p) => {
      const combos = tracker.combos(p.seat, dead);
      return {
        seat: p.seat, name: p.name, position: p.position, style: styles[p.seat],
        committed: p.committed, stack: p.stack, allIn: p.allIn,
        combos,
        strengths: combos.map((c) => strength(c.cards, board)),
        outs: combos.map((c) => (board.length ? draws(c.cards, board).outs : 0)),
        range: describeRange(combos, board, dead),
      };
    });

  const main = equity(hole, board, opponents.map((o) => o.combos), {
    iterations: street === 'preflop' ? ITER.mainPre : ITER.mainPost, seed: 11, exactLimit: 150000,
  });
  const eq = main.equity;
  const toCall = legal.toCall;
  const pot = view.pot;
  const A = { view, heroSeat, hole, board, R, opponents, raisesThisStreet, bb, street, ip, eq, mainEquity: main, pot, toCall, legal };

  // Options
  const options = [];
  if (toCall > 0) {
    options.push({ type: 'fold', ev: 0 });
    options.push({ type: 'call', ev: eq * R * (pot + toCall) - toCall });
  } else {
    options.push({ type: 'check', ev: eq * R * pot });
  }
  const agg = legal.raise || legal.bet;
  if (agg) {
    const type = legal.raise ? 'raise' : 'bet';
    const sizes = new Set();
    if (street === 'preflop') {
      if (raisesThisStreet === 0) {
        const limpers = view.log.filter((e) => e.street === 'preflop' && e.type === 'call').length;
        sizes.add(Math.round((2.5 + limpers) * bb));
        sizes.add(Math.round((3 + limpers) * bb));
      } else {
        sizes.add(Math.round(view.currentBet * 3));
        sizes.add(Math.round(view.currentBet * 4));
      }
      if (agg.max <= 40 * bb + me.committed) sizes.add(agg.max);
    } else {
      const base = pot + toCall;
      const fracs = toCall > 0 ? [0.75, 1] : [0.33, 0.5, 0.75, 1];
      for (const f of fracs) sizes.add(Math.round(view.currentBet + base * f));
      sizes.add(agg.max);
    }
    for (let to of sizes) {
      to = Math.max(agg.min, Math.min(agg.max, to));
      if (options.some((o) => o.to === to)) continue;
      const r = evAggressive(A, to);
      options.push({ type, to, frac: (to - view.currentBet) / (pot + toCall), ...r });
    }
  }
  options.sort((a, b) => b.ev - a.ev);
  A.options = options;
  // Among options worth about the same (within the tolerance), recommend the one that risks least.
  const tol = Math.max(0.25 * bb, 0.02 * pot);
  const cost = (o) => (o.type === 'fold' || o.type === 'check' ? 0 : o.type === 'call' ? toCall : o.to - me.committed);
  A.tol = tol;
  A.best = options.filter((o) => o.ev >= options[0].ev - tol).sort((a, b) => cost(a) - cost(b))[0];

  // Preflop chart advice
  if (street === 'preflop') {
    const top = 1 - preflopStrength(hole);
    let chart;
    if (raisesThisStreet === 0) {
      const open = CHART.open[me.position] ?? 0.2;
      chart = { action: top <= open ? 'raise' : toCall === 0 ? 'check' : 'fold', top, limit: open, text: `Hands in the top ${pctStr(open)} are opened from ${me.position}.` };
    } else {
      const tb = CHART.threeBet * (raisesThisStreet >= 2 ? 0.3 : 1);
      const flat = (CHART.flat + (me.position === 'BB' ? CHART.bbDefendExtra : 0)) * (raisesThisStreet >= 2 ? 0.3 : 1);
      chart = {
        action: top <= tb ? 'raise' : top <= tb + flat ? 'call' : 'fold', top, limit: tb + flat,
        text: `Against a raise: re-raise the top ${pctStr(tb)}, call the next ${pctStr(flat)}${me.position === 'BB' ? ' (wider in the big blind: you already have 1 BB in)' : ''}, fold the rest.`,
      };
    }
    A.chart = chart;
  }

  // Facts used by the verdict
  A.draw = board.length && board.length < 5 ? draws(hole, board) : { outs: 0, flush: false, straight: 0 };
  A.price = potOdds(toCall, pot);
  if (toCall > 0) {
    A.maxCall = eq >= 1 ? Infinity : (eq * R * pot) / (1 - eq * R);
    A.impliedNeeded = impliedOddsNeeded(eq * R, toCall, pot);
  }
  return A;
}

// ---------- verdict ----------
function optionFor(A, action) {
  if (action.type === 'fold' || action.type === 'call' || action.type === 'check') {
    return A.options.find((o) => o.type === action.type) ?? { type: action.type, ev: 0 };
  }
  const found = A.options.find((o) => o.to === action.amount);
  if (found) return found;
  const r = evAggressive(A, action.amount);
  return { type: action.type, to: action.amount, frac: (action.amount - A.view.currentBet) / (A.pot + A.toCall), ...r };
}

function fracLabel(f) {
  if (f == null || !isFinite(f)) return '';
  const named = [[1 / 3, '⅓ pot'], [0.5, '½ pot'], [2 / 3, '⅔ pot'], [0.75, '¾ pot'], [1, 'pot']];
  for (const [x, n] of named) if (Math.abs(f - x) < 0.06) return n;
  return f > 1 ? `${Math.round(f * 10) / 10}× pot` : `${Math.round(f * 100)}% pot`;
}
const actionName = (o, bb) => {
  if (o.type === 'fold') return 'Fold';
  if (o.type === 'check') return 'Check';
  if (o.type === 'call') return 'Call';
  const f = o.frac != null && o.frac > 0 ? ` (${fracLabel(o.frac)})` : '';
  return `${o.type === 'bet' ? 'Bet' : 'Raise to'} ${bbStr(o.to, bb)}${f}`;
};

/**
 * Judge a decision. input = {estimate (0..1 or null), confidence (0.5..0.9 or null), reasons: [], action: {type, amount}}
 */
export function judge(A, input, db = [], extra = {}) {
  const { bb, eq, pot, toCall, street, view, heroSeat } = A;
  const me = view.players[heroSeat];
  const chosen = optionFor(A, input.action);
  let best = A.best;
  if (A.chart) {
    // Before the flop the chart decides; the model supplies the size of the mistake.
    const want = A.chart.action;
    const sameType = A.options.filter((o) => (want === 'raise' ? o.type === 'raise' || o.type === 'bet' : o.type === want));
    if (sameType.length) {
      const top = Math.max(...sameType.map((o) => o.ev));
      best = sameType.filter((o) => o.ev >= top - A.tol).sort((a, b) => (a.to ?? 0) - (b.to ?? 0))[0];
    }
  }
  const tol = A.tol;
  const lost = Math.max(0, best.ev - chosen.ev);
  const correct = lost <= tol;
  const lostBB = correct ? 0 : lost / bb;

  const passive = (t) => t === 'check' || t === 'call';
  const aggressive = (t) => t === 'bet' || t === 'raise';
  let mistake = null;
  if (!correct) {
    if (street === 'preflop') mistake = chosen.type === 'fold' ? 'Preflop: too tight' : best.type === 'fold' || best.type === 'check' ? 'Preflop: too loose' : 'Preflop: wrong action';
    else if (chosen.type === 'call' && best.type === 'fold') mistake = 'Calling without the price';
    else if (chosen.type === 'fold') mistake = 'Folding too much';
    else if (passive(chosen.type) && aggressive(best.type)) mistake = 'Too passive with a strong hand';
    else if (aggressive(chosen.type) && aggressive(best.type)) mistake = 'Bet sizing';
    else if (aggressive(chosen.type)) mistake = (chosen.eqWhenCalled ?? eq) < 0.4 ? 'Bluffing into calls' : 'Overplaying the hand';
    else mistake = 'Other';
  }

  const label = toCall > 0 && street !== 'preflop' && ['fold', 'call'].includes(best.type) && ['fold', 'call'].includes(chosen.type) ? 'maths' : 'judgement';

  // Steps: the maths with the real numbers
  const steps = [];
  const B = (x) => bbStr(x, bb);
  const opp = A.opponents;
  if (toCall > 0) {
    steps.push({ title: 'The price', text: `You pay ${B(toCall)} to win ${B(pot)}. ${B(toCall)} ÷ (${B(pot)} + ${B(toCall)}) = ${pctStr(A.price.required, 1)}. That is how often you must win to break even.` });
  } else {
    steps.push({ title: 'The pot', text: `The pot is ${B(pot)} and it costs nothing to check.` });
  }
  let eqText = `Against the range assumed${opp.length > 1 ? ' for each opponent' : ''}, you win ${pctStr(eq, 1)} of the time`;
  eqText += A.mainEquity.method === 'exact' ? ' (counted exactly over every remaining card).' : ` (simulated over ${A.mainEquity.samples.toLocaleString()} deals, ±${pctStr(2 * A.mainEquity.stderr, 1)}).`;
  if (A.draw.outs) {
    const toCome = view.board.length === 3 ? 2 : 1;
    eqText += ` Your draw has about ${A.draw.outs} outs: ${pctStr(outsProbability(A.draw.outs, 52 - 2 - view.board.length, toCome), 1)} to hit by the ${toCome === 2 ? 'river' : 'next card'}. That's already counted in the ${pctStr(eq, 1)}.`;
  }
  steps.push({ title: 'Your equity', text: eqText });
  if (A.R < 1) steps.push({ title: 'Position', text: `Before the flop you rarely get to use all your equity. ${A.ip ? 'In position' : 'Out of position'} the coach counts ${pctStr(A.R)} of it: ${pctStr(eq * A.R, 1)}.` });
  if (toCall > 0) {
    const callO = A.options.find((o) => o.type === 'call');
    steps.push({ title: 'Calling', text: `${pctStr(eq * A.R, 1)} × ${B(pot + toCall)} − ${B(toCall)} = ${B(callO.ev)} on average.` });
  }
  const aggOpts = A.options.filter((o) => aggressive(o.type));
  if (aggOpts.length) {
    const bestAgg = aggOpts[0];
    steps.push({
      title: bestAgg.type === 'bet' ? 'Betting' : 'Raising',
      text: `${actionName(bestAgg, bb)}: they fold ${pctStr(bestAgg.foldEq)} of the time and re-raise ${pctStr(bestAgg.raiseBack)} (counted as you folding). When called you win ${pctStr(bestAgg.eqWhenCalled, 1)}. Average result: ${B(bestAgg.ev)}.${opp.length > 1 ? ' With several opponents this assumes only the most likely caller stays in.' : ''}`,
    });
  }
  if (A.chart) steps.push({ title: 'Chart', text: `Your hand is in the top ${pctStr(A.chart.top)} of starting hands. ${A.chart.text}` });
  steps.push({
    title: 'Comparison',
    text: A.options.slice(0, 4).map((o) => `${actionName(o, bb)}: ${B(o.ev)}`).join(' · ') + (aggressive(chosen.type) && !A.options.slice(0, 4).includes(chosen) ? ` · Yours, ${actionName(chosen, bb)}: ${B(chosen.ev)}` : ''),
  });

  // Estimate and confidence
  let estimate = null;
  if (input.estimate != null) {
    const diff = input.estimate - eq;
    estimate = { said: input.estimate, actual: eq, diff, kind: Math.abs(diff) <= 0.07 ? 'accurate' : diff > 0 ? 'overestimate' : 'underestimate' };
    steps.push({ title: 'Your estimate', text: `You said ${pctStr(input.estimate)}. The figure is ${pctStr(eq, 1)}, so you were ${Math.abs(diff) <= 0.07 ? 'close' : `${Math.round(Math.abs(diff) * 1000) / 10} points too ${diff > 0 ? 'high' : 'low'}`}.` });
  }

  // Headline
  const headline = correct
    ? `${actionName(chosen, bb)} is right. ${label === 'maths' ? `You need ${pctStr(A.price.required, 1)} and have ${pctStr(eq * A.R, 1)}.` : ''}`.trim()
    : `${actionName(chosen, bb)} is a mistake. ${actionName(best, bb)} is better by ${B(best.ev - chosen.ev)}.${label === 'maths' ? ` You need ${pctStr(A.price.required, 1)} and have ${pctStr(eq * A.R, 1)}.` : ''}`;

  const reasonNotes = (input.reasons ?? []).map((r) => ({ id: r, label: REASONS[r], ...challenge(r, A, chosen, extra) }));
  const changes = whatWouldChange(A, chosen, best, extra);

  const tags = buildTags(A, { correct, mistake, estimate, input, extra, chosen });
  const lessons = matchLessons(db, tags);

  return {
    label,
    labelWhy: label === 'maths' ? 'Pot odds against your equity with the range shown. No guesswork beyond the range.' : 'Depends on how opponents react to bets, or on a chart. The model estimates this from each bot style.',
    correct, lostBB, mistake, headline, steps, estimate, reasonNotes, changes, lessons, tags,
    chosen: { type: chosen.type, to: chosen.to, ev: chosen.ev / bb },
    best: { type: best.type, to: best.to, ev: best.ev / bb },
    equity: eq,
    ranges: A.opponents.map((o) => ({ name: o.name, style: o.style, position: o.position, ...o.range })),
    street, position: me.position, potBB: pot / bb,
    betFrac: aggressive(chosen.type) ? chosen.frac : null,
    bestFrac: aggressive(best.type) ? best.frac : null,
  };

}

function challenge(id, A, chosen, extra) {
  const { eq, bb, toCall, pot, street, view } = A;
  const B = (x) => bbStr(x, bb);
  const opp = A.opponents[0];
  const styleLabel = opp ? STYLES[opp.style].label.toLowerCase() : '';
  switch (id) {
    case 'price': {
      if (toCall === 0) return { ok: null, kind: 'maths', text: 'There was no price to pay: checking was free.' };
      const ok = eq * A.R >= A.price.required;
      return { ok, kind: 'maths', text: ok ? `Right. You need ${pctStr(A.price.required, 1)} and have ${pctStr(eq * A.R, 1)}.` : `Wrong. You need ${pctStr(A.price.required, 1)} and have ${pctStr(eq * A.R, 1)}.` };
    }
    case 'draw': {
      if (!A.draw.outs) return { ok: false, kind: 'maths', text: street === 'river' ? 'On the river there is nothing left to draw to.' : street === 'preflop' ? 'Before the flop nobody has a draw yet.' : "You don't have a real draw (8 or more outs, or a flush draw)." };
      return { ok: null, kind: 'maths', text: `True: about ${A.draw.outs} outs. But a draw is a reason to check the price, not a reason to call. It's already in your ${pctStr(eq, 1)}.` };
    }
    case 'strong': {
      const ok = eq >= 0.5;
      return { ok, kind: 'maths', text: ok ? `Against the assumed range you win ${pctStr(eq, 1)}. Yes, strong.` : `Strong on its own, maybe. Against the hands they actually play this way you win only ${pctStr(eq, 1)}.` };
    }
    case 'bluff': {
      if (!opp) return { ok: null, kind: 'judgement', text: '' };
      const air = opp.range.mix ? opp.range.mix.air : null;
      const st = STYLES[opp.style];
      const often = st.bluff >= 0.2 ? 'often' : st.bluff >= 0.1 ? 'sometimes' : 'rarely';
      let text;
      if (air == null) text = `${st.label} players bluff ${often}.`;
      else if (air < 0.2) text = `Only ${pctStr(air)} of the range assumed for ${opp.name} is weak. ${st.label} players bluff ${often}${often === 'rarely' ? '' : ' in general'}, but the way this hand has gone leaves few bluffs.`;
      else text = `About ${pctStr(air)} of the range assumed for ${opp.name} is weak or a bluff. ${st.label} players bluff ${often}.`;
      return { ok: air != null ? air >= 0.3 : null, kind: 'judgement', text };
    }
    case 'implied': {
      if (street === 'river') return { ok: false, kind: 'maths', text: 'No cards to come, so there are no implied odds.' };
      if (toCall === 0) return { ok: null, kind: 'judgement', text: 'Implied odds matter when you pay to draw. Here you could check for free.' };
      const need = A.impliedNeeded;
      const eff = Math.min(view.players[A.heroSeat].stack, ...A.opponents.map((o) => o.stack));
      const payer = opp && (opp.style === 'loose' || opp.style === 'passive');
      return { ok: need <= 0 ? true : need < eff * 0.3 && payer, kind: 'judgement', text: need <= 0 ? 'You already have the direct price. Implied odds are a bonus.' : `You'd need to win at least ${B(need)} more on later streets, on average, when you hit. The effective stack is ${B(eff)}. A ${styleLabel} player ${payer ? 'often pays off' : 'rarely pays off big when the draw comes in'}.` };
    }
    case 'position': {
      if (street === 'preflop') return { ok: A.ip, kind: 'judgement', text: A.ip ? 'Yes: you act last after the flop.' : 'No: you will act first after the flop.' };
      return { ok: A.ip, kind: 'maths', text: A.ip ? 'Yes, you act last. That helps you realise your equity.' : 'No. You act first on later streets.' };
    }
    case 'foldeq': {
      const opt = chosen.foldEq != null ? chosen : A.options.find((o) => o.foldEq != null);
      if (!opt) return { ok: null, kind: 'judgement', text: 'Raising was not possible here.' };
      const need = bluffBreakEven(opt.invest, pot);
      return { ok: opt.foldEq >= need, kind: 'judgement', text: `To ${actionName(opt, bb).toLowerCase()} they fold about ${pctStr(opt.foldEq)}. A pure bluff of that size needs ${pctStr(need)} folds.` };
    }
    case 'value': {
      if (!(chosen.type === 'bet' || chosen.type === 'raise')) return { ok: null, kind: 'judgement', text: "You didn't bet, so this reason didn't lead to an action." };
      const ok = chosen.eqWhenCalled >= 0.5;
      return { ok, kind: 'judgement', text: `When called you win ${pctStr(chosen.eqWhenCalled, 1)}. ${ok ? 'Worse hands do call. This is a value bet.' : 'Mostly better hands call. This is not a value bet.'}` };
    }
    case 'protect': {
      const d = opp?.range.mix?.draw;
      return { ok: d != null ? d >= 0.15 : null, kind: 'judgement', text: d != null ? `About ${pctStr(d)} of the range assumed for ${opp.name} is a strong draw.` : 'No draws exist before the flop.' };
    }
    case 'potcontrol':
      return { ok: eq > 0.35 && eq < 0.65, kind: 'judgement', text: `With ${pctStr(eq, 1)} equity, ${eq > 0.35 && eq < 0.65 ? 'a medium hand: keeping the pot small is reasonable.' : eq >= 0.65 ? "you're well ahead. A small pot leaves money on the table." : "you're behind. The pot size isn't your problem."}` };
    case 'trap':
      return { ok: eq >= 0.7 && opp && STYLES[opp.style].bluff >= 0.14, kind: 'judgement', text: `Trapping works against players who bet for you. ${opp ? `A ${styleLabel} player bets weak hands ${STYLES[opp.style].bluff >= 0.14 ? 'often enough' : 'rarely'}.` : ''}` };
    case 'invested':
      return { ok: false, kind: 'judgement', text: `Sunk cost. Chips you put in earlier already belong to the pot. The only decision is whether the next ${B(toCall)} is worth it.` };
    case 'gut':
      return { ok: false, kind: 'judgement', text: "A feeling isn't evidence. Name what in the betting supports it, or drop it." };
    case 'tilt':
      return { ok: false, kind: 'judgement', text: 'Earlier results have no bearing on this decision. Chasing losses is the most expensive reason in poker and in investing.' };
    default:
      return { ok: null, kind: 'judgement', text: '' };
  }
}

function whatWouldChange(A, chosen, best, extra) {
  const out = [];
  const { bb, eq, toCall, pot, street } = A;
  const B = (x) => bbStr(x, bb);
  if (toCall > 0 && A.maxCall !== undefined) {
    if (A.maxCall < toCall) out.push({ kind: 'maths', text: `If the bet you face were ${B(A.maxCall)} or less (it's ${B(toCall)}), calling would break even.` });
    else if (A.maxCall !== Infinity) out.push({ kind: 'maths', text: `Calling stays profitable up to a bet of ${B(A.maxCall)}. Above that, fold.` });
    if (street !== 'river' && street !== 'preflop' && A.impliedNeeded > 0) {
      out.push({ kind: 'judgement', text: `Implied odds: if you'd win ${B(A.impliedNeeded)} or more later when you hit, calling breaks even.` });
    }
  }
  if (extra.altStyle && extra.altEquity != null) {
    const alt = extra.altEquity;
    const needed = toCall > 0 ? A.price.required : null;
    out.push({
      kind: 'maths',
      text: `If ${extra.altName} were ${STYLES[extra.altStyle].label.toLowerCase()} instead of ${STYLES[extra.origStyle].label.toLowerCase()}, the same betting means a different range: your equity would be ${pctStr(alt, 1)}${needed != null ? `. ${alt * A.R >= needed ? 'Call.' : 'Fold.'}` : '.'}`,
    });
  }
  if (street !== 'river' && street !== 'preflop' && A.draw.outs) {
    out.push({ kind: 'judgement', text: 'A card that completes your draw changes everything. So does a scare card that completes theirs.' });
  }
  if (!out.length) out.push({ kind: 'judgement', text: best.type === chosen.type ? 'Nothing likely: the answer is clear with these numbers.' : `A much ${best.type === 'fold' ? 'looser' : 'tighter'} opponent would change it.` });
  return out;
}

function buildTags(A, { correct, mistake, estimate, input, extra, chosen }) {
  const t = new Set();
  t.add(`street:${A.street}`);
  t.add(A.toCall > 0 ? 'spot:facing-bet' : 'spot:no-bet');
  if (A.street === 'preflop') t.add(A.raisesThisStreet === 0 ? 'spot:unopened' : 'spot:facing-raise');
  t.add(A.ip ? 'position:in' : 'position:out');
  t.add(`pos:${A.view.players[A.heroSeat].position}`);
  if (A.draw.flush) t.add('hand:flush-draw');
  if (A.draw.straight) t.add('hand:straight-draw');
  if (A.draw.outs >= 12) t.add('hand:combo-draw');
  if (A.eq >= 0.7) t.add('hand:strong');
  if (A.eq < 0.3) t.add('hand:weak');
  if (A.opponents.length > 1 && A.street !== 'preflop') t.add('multiway');
  for (const o of A.opponents) t.add(`villain:${o.style}`);
  // Who bet or raised on this street (blinds don't count).
  for (const e of A.view.log) {
    if (e.street === A.street && (e.type === 'bet' || e.type === 'raise') && e.seat !== A.heroSeat) {
      const o = A.opponents.find((x) => x.seat === e.seat);
      if (o) t.add(`aggressor:${o.style}`);
    }
  }
  t.add(correct ? 'result:correct' : 'result:mistake');
  if (mistake) t.add(`mistake:${mistake}`);
  if (estimate) t.add(`estimate:${estimate.kind}`);
  if (input.confidence >= 0.8 && !correct) t.add('confidence:overconfident');
  if (input.confidence != null && input.confidence <= 0.6 && correct) t.add('confidence:underconfident');
  for (const r of input.reasons ?? []) t.add(`reason:${r}`);
  if (extra.afterBigLoss) t.add('state:after-big-loss');
  if (input.timedOut) t.add('state:timeout');
  if (chosen.type === 'bet' || chosen.type === 'raise') t.add('action:aggressive');
  t.add(`action:${chosen.type}`);
  return [...t];
}

/** Coach entries whose conditions all hold, most specific first. */
export function matchLessons(db, tags, limit = 2) {
  const have = new Set(tags);
  return db
    .map((e) => {
      const all = e.when?.all ?? [];
      const any = e.when?.any ?? [];
      if (!all.every((x) => have.has(x))) return null;
      const anyHits = any.filter((x) => have.has(x)).length;
      if (any.length && !anyHits) return null;
      return { e, score: all.length * 2 + anyHits };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.e);
}

/** What the coach says before you act. Fewer words as your hint level falls. */
export function prompt(view, heroSeat, styles, hintLevel) {
  if (hintLevel <= 0) return null;
  const bb = view.bb;
  const me = view.players[heroSeat];
  const toCall = Math.max(0, view.currentBet - me.committed);
  const last = [...view.log].reverse().find((e) => e.street === view.street && (e.type === 'bet' || e.type === 'raise'));
  if (hintLevel === 1) return 'Key decision.';
  let s = '';
  if (last && last.seat !== heroSeat) {
    const p = view.players[last.seat];
    s = `${p.name} (${STYLES[styles[last.seat]].label.toLowerCase()}) ${last.type === 'bet' ? 'bets' : 'raises to'} ${bbStr(last.amount, bb)}.`;
  } else if (toCall === 0) s = 'Checked to you.';
  if (hintLevel >= 3) {
    s += toCall > 0
      ? ` Calling costs ${bbStr(toCall, bb)} to win ${bbStr(view.pot, bb)}. Work out the price before you think about your hand.`
      : ` Pot ${bbStr(view.pot, bb)}. Ask: will worse hands call a bet, or better hands fold?`;
  }
  return `${s} Estimate how often you win, then act.`.trim();
}
