// Turns stored decisions and hands into the numbers on the Tracker screen.
// Chips won or lost are never part of the decision score.

export const decisionPoints = (d) => (d.correct ? 100 : 100 * Math.exp(-d.lostBB / 3));

export function sampleWarning(n) {
  if (n === 0) return 'No scored decisions yet. Play Guided mode to start building a sample.';
  if (n < 30) return `Only ${n} scored decisions. That's too few to mean much: treat every number here as noise for now.`;
  if (n < 300) return `${n} scored decisions. That's still a small sample: read these as rough signals. They become reliable at about 300.`;
  return null;
}

export const LEVELS = [
  { n: 1, name: 'Beginner', min: 0, hints: 3 },
  { n: 2, name: 'Learner', min: 55, hints: 3 },
  { n: 3, name: 'Solid', min: 70, hints: 2, needs: 60 },
  { n: 4, name: 'Strong', min: 80, hints: 1, needs: 150 },
  { n: 5, name: 'Sharp', min: 88, hints: 0, needs: 300 },
];

export function levelFor(score, n) {
  let lvl = LEVELS[0];
  for (const L of LEVELS) if (score >= L.min && n >= (L.needs ?? 30)) lvl = L;
  if (n < 30) lvl = LEVELS[0];
  return lvl;
}

const DRILLS = {
  'Calling without the price': { drill: 'Price It', why: 'Timed pot-odds spots until the price is automatic.' },
  'Folding too much': { drill: 'Price It', why: 'Learn when the price makes a call correct even with a weak-looking hand.' },
  'Too passive with a strong hand': { drill: 'Size It', why: 'Practise sizing bets to get paid.' },
  'Bet sizing': { drill: 'Size It', why: 'Repeated sizing decisions with instant feedback.' },
  'Bluffing into calls': { drill: 'Read the Range', why: 'See which opponents actually fold before you bluff them.' },
  'Overplaying the hand': { drill: 'Read the Range', why: "Update what they hold as they act, instead of falling for your own hand." },
  'Preflop: too loose': { drill: 'Guided mode, preflop focus', why: 'Starting-hand discipline by position.' },
  'Preflop: too tight': { drill: 'Guided mode, preflop focus', why: 'Steal more from late position.' },
  'Preflop: wrong action': { drill: 'Guided mode, preflop focus', why: 'Raise or fold; calling is rarely best.' },
  Overconfidence: { drill: 'Trade the Hand', why: 'Practise acting on probabilities that change, without certainty.' },
  'Misjudging equity': { drill: 'Price It', why: 'Estimate, then see the exact figure, many times.' },
  'Play after big losses': { drill: 'Size It', why: 'Bankroll discipline when results go against you.' },
  'Other': { drill: 'Guided mode', why: 'Keep the coach at every decision.' },
};

/** All the tracker numbers. */
export function computeStats(state) {
  const all = state.decisions;
  const hands = state.hands.length;
  const recent = all.slice(-200);
  const n = all.length;
  const score = recent.length ? recent.reduce((s, d) => s + decisionPoints(d), 0) / recent.length : 0;
  const prev = all.slice(-400, -200);
  const prevScore = prev.length >= 30 ? prev.reduce((s, d) => s + decisionPoints(d), 0) / prev.length : null;
  const level = levelFor(score, n);
  const chipsBB = state.hands.reduce((s, h) => s + h.netBB, 0);

  // Value lost per 100 hands, by mistake type
  const byMistake = {};
  for (const d of all) if (d.mistake) byMistake[d.mistake] = (byMistake[d.mistake] ?? 0) + d.lostBB;
  const lostPer100 = Object.entries(byMistake)
    .map(([type, total]) => ({ type, per100: hands ? (total / hands) * 100 : 0, count: all.filter((d) => d.mistake === type).length }))
    .sort((a, b) => b.per100 - a.per100);
  const totalLostPer100 = lostPer100.reduce((s, x) => s + x.per100, 0);

  // Calibration
  const calibration = [0.5, 0.6, 0.7, 0.8, 0.9].map((c) => {
    const ds = all.filter((d) => d.confidence === c);
    return { confidence: c, n: ds.length, right: ds.length ? ds.filter((d) => d.correct).length / ds.length : null };
  });
  const withConf = all.filter((d) => d.confidence != null);
  const avgConf = withConf.length ? withConf.reduce((s, d) => s + d.confidence, 0) / withConf.length : null;
  const hitRate = withConf.length ? withConf.filter((d) => d.correct).length / withConf.length : null;

  // Win % estimates vs equity
  const est = all.filter((d) => d.estimate != null);
  const estimates = {
    n: est.length,
    bias: est.length ? est.reduce((s, d) => s + (d.estimate - d.equity), 0) / est.length : null,
    absError: est.length ? est.reduce((s, d) => s + Math.abs(d.estimate - d.equity), 0) / est.length : null,
    points: est.slice(-60).map((d) => ({ said: d.estimate, actual: d.equity })),
  };

  // Bet sizing
  const aggr = all.filter((d) => d.betFrac != null);
  const sizing = {
    n: aggr.length,
    avgFrac: aggr.length ? aggr.reduce((s, d) => s + d.betFrac, 0) / aggr.length : null,
    avgBestFrac: aggr.filter((d) => d.bestFrac != null).length
      ? aggr.filter((d) => d.bestFrac != null).reduce((s, d) => s + d.bestFrac, 0) / aggr.filter((d) => d.bestFrac != null).length
      : null,
    mistakes: all.filter((d) => d.mistake === 'Bet sizing').length,
  };

  // Folding discipline: of spots where folding was best against a bet, how often you folded
  const shouldFold = all.filter((d) => d.facingBet && d.best === 'fold');
  const folding = { n: shouldFold.length, rate: shouldFold.length ? shouldFold.filter((d) => d.action === 'fold').length / shouldFold.length : null };

  // Play after big losses
  const after = all.filter((d) => d.afterBigLoss);
  const normal = all.filter((d) => !d.afterBigLoss);
  const avg = (ds) => (ds.length ? ds.reduce((s, d) => s + decisionPoints(d), 0) / ds.length : null);
  const tilt = { n: after.length, after: avg(after), normal: avg(normal) };

  // Trend by session
  const trend = state.sessions.filter((s) => s.decisions > 0).slice(-12).map((s) => ({ id: s.id, score: s.score, start: s.start }));

  // Top weaknesses
  const cands = lostPer100.filter((x) => x.count >= 1).map((x) => ({ type: x.type, weight: x.per100, detail: `${x.per100.toFixed(1)} BB lost per 100 hands (${x.count === 1 ? 'once' : `${x.count} times`})` }));
  const hi = calibration.filter((c) => c.confidence >= 0.8 && c.n >= 8);
  const overGap = hi.length ? hi.reduce((s, c) => s + (c.confidence - c.right) * c.n, 0) / hi.reduce((s, c) => s + c.n, 0) : 0;
  if (overGap > 0.12) {
    const right = hi.reduce((s, c) => s + c.right * c.n, 0) / hi.reduce((s, c) => s + c.n, 0);
    cands.push({ type: 'Overconfidence', weight: overGap * 20, detail: `When you say 80–90% sure, you're right ${Math.round(right * 100)}% of the time` });
  }
  if (estimates.n >= 10 && estimates.absError > 0.1) cands.push({ type: 'Misjudging equity', weight: estimates.absError * 30, detail: `Win % guesses are off by ${Math.round(estimates.absError * 100)} points on average` });
  if (tilt.n >= 10 && tilt.normal - tilt.after > 8) cands.push({ type: 'Play after big losses', weight: (tilt.normal - tilt.after) / 3, detail: `Score drops from ${Math.round(tilt.normal)} to ${Math.round(tilt.after)} after a big loss` });
  cands.sort((a, b) => b.weight - a.weight);
  const weaknesses = cands.slice(0, 3);
  const nextDrill = weaknesses.length ? { ...DRILLS[weaknesses[0].type] ?? DRILLS.Other, forType: weaknesses[0].type } : { drill: 'Guided mode', why: 'Build a sample first: play 30+ coached decisions.', forType: null };

  return {
    n, hands, score, prevScore, level, chipsBB, lostPer100, totalLostPer100, calibration, avgConf, hitRate,
    estimates, sizing, folding, tilt, trend, weaknesses, nextDrill, warning: sampleWarning(n),
  };
}

/** One poker lesson and one investing rule for the end of a session, chosen by its biggest mistake. */
export function sessionLesson(sessionDecisions, db) {
  const by = {};
  for (const d of sessionDecisions) if (d.mistake) by[d.mistake] = (by[d.mistake] ?? 0) + d.lostBB;
  const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0]?.[0];
  const overconf = sessionDecisions.filter((d) => d.confidence >= 0.8 && !d.correct).length >= 3;
  const tags = top ? [`mistake:${top}`] : overconf ? ['confidence:overconfident'] : ['session:clean'];
  const candidates = db.filter((e) => e.lesson && e.rule && (e.when?.any ?? []).concat(e.when?.all ?? []).some((t) => tags.includes(t)));
  const pool = candidates.length ? candidates : db.filter((e) => e.lesson && e.rule && e.topic === 'general');
  const pick = pool[sessionDecisions.length % Math.max(1, pool.length)] ?? null;
  return { focus: top ?? (overconf ? 'Overconfidence' : null), entry: pick };
}
