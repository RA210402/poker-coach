// Runs a 6-player cash game: deals hands, lets bots act, asks the UI for the hero's decisions,
// gets the coach's verdicts and records everything for the tracker.
import { Hand } from './game.js';
import { fullDeck, shuffle, mulberry32 } from './cards.js';
import { botDecide } from './bots.js';
import { RangeTracker } from './rangeTracker.js';
import { spotFromView, preflopStrength, CHART } from './model.js';
import { analyse, judge, prompt } from './coach.js';
import { equity } from './odds.js';

export const BB = 10; // chips per big blind
export const START = 100 * BB;
export const HERO = 0;

export const LINEUPS = {
  normal: [
    { name: 'Mia', style: 'passive' },
    { name: 'Dex', style: 'loose' },
    { name: 'Ivo', style: 'balanced' },
    { name: 'Kai', style: 'aggressive' },
    { name: 'Rook', style: 'tight' },
  ],
  pressure: [
    { name: 'Kai', style: 'aggressive' },
    { name: 'Ivo', style: 'balanced' },
    { name: 'Zed', style: 'aggressive' },
    { name: 'Rook', style: 'tight' },
    { name: 'Ana', style: 'balanced' },
  ],
};

/** Should the coach stop the hero here? */
export function isKeyDecision(view, seat = HERO) {
  if (view.street !== 'preflop') return true;
  const me = view.players[seat];
  const top = 1 - preflopStrength(me.hole);
  const raises = view.log.filter((e) => e.street === 'preflop' && e.type === 'raise').length;
  if (raises > 0) return top <= 0.5;
  const open = CHART.open[me.position] ?? 0.2;
  if (view.currentBet - me.committed === 0) return top <= 0.3; // big blind option
  return top <= open + 0.15;
}

export class Session {
  /**
   * @param {object} o
   * @param {'guided'|'play'|'pressure'} o.mode
   * @param {object} o.state   persisted app state (from storage.js)
   * @param {Array} o.db       coach entries
   * @param {object} o.hooks   {heroDecision(req) => Promise<{action, input}>, showVerdict?(v) => Promise, onChange?(), wait?(ms) => Promise}
   */
  constructor({ mode, state, db, hooks, seed = Date.now() }) {
    this.mode = mode;
    this.state = state;
    this.db = db;
    this.hooks = hooks;
    this.rng = mulberry32(seed);
    this.lineup = mode === 'pressure' ? LINEUPS.pressure : LINEUPS.normal;
    const saved = state.table;
    this.stacks = saved?.stacks?.length === 6 ? saved.stacks.slice() : [START, START, START, START, START, START];
    this.button = saved?.button ?? 0;
    this.styles = Object.fromEntries(this.lineup.map((b, i) => [i + 1, b.style]));
    this.names = ['You', ...this.lineup.map((b) => b.name)];
    this.handNo = 0;
    this.bigLossCountdown = 0;
    this.record = {
      id: `s${Date.now()}`, start: Date.now(), end: null, mode, hands: 0, netBB: 0, decisions: 0, score: null,
    };
    this.sessionDecisions = [];
    this.hand = null;
    this.review = [];
  }

  get heroBusted() {
    return this.stacks[HERO] < BB;
  }

  rebuyHero() {
    this.stacks[HERO] = START;
    this.state.table = { ...(this.state.table ?? {}), heroRebuys: (this.state.table?.heroRebuys ?? 0) + 1 };
  }

  _toughHole() {
    // Pressure mode: more hands near the edge of the opening range, where decisions are hard.
    if (this.mode !== 'pressure' || this.rng() < 0.4) return undefined;
    for (let i = 0; i < 30; i++) {
      const [a, b] = shuffle(fullDeck(), this.rng);
      const top = 1 - preflopStrength([a, b]);
      if (top > 0.08 && top < 0.45) return [a, b];
    }
    return undefined;
  }

  /** Play one hand to the end. */
  async playHand() {
    if (this.heroBusted) throw new Error('Hero needs a rebuy');
    // Bots top up to 100 BB below 40 BB, and a bot above 250 BB leaves and is replaced at 100 BB,
    // so you always face roughly 100 BB stacks, as the game is designed for.
    for (let i = 1; i < 6; i++) if (this.stacks[i] < 40 * BB || this.stacks[i] > 250 * BB) this.stacks[i] = START;
    const hero = this._toughHole();
    const hand = new Hand({
      players: this.names.map((name, i) => ({ id: `p${i}`, name, stack: this.stacks[i] })),
      button: this.button,
      sb: BB / 2,
      bb: BB,
      rng: this.rng,
      holeCards: hero ? { [HERO]: hero } : undefined,
    });
    this.hand = hand;
    this.handNo++;
    const tracker = new RangeTracker();
    tracker.reset(this.lineup.map((b, i) => ({ seat: i + 1, style: b.style })));
    const afterBigLoss = this.bigLossCountdown > 0;
    const handReview = [];
    this.hooks.onChange?.();

    while (!hand.isOver) {
      const seat = hand.toAct;
      if (seat === HERO) {
        const view = hand.viewFor(HERO);
        const key = isKeyDecision(view);
        const hint = this.hintLevel();
        const snapshot = { view, heroSeat: HERO, tracker: cloneTracker(tracker), styles: this.styles };
        const reply = await this.hooks.heroDecision({
          view, key, mode: this.mode,
          prompt: key ? prompt(view, HERO, this.styles, hint) : null,
          hintLevel: hint,
        });
        const action = normalise(reply.action, view.legal);
        if (key) {
          const work = () => this._judge(snapshot, { ...reply.input, action, timedOut: !!reply.timedOut }, afterBigLoss);
          if (this.mode === 'play') handReview.push({ street: view.street, work, action });
          else {
            const verdict = await this._withBusy(work);
            if (reply.timedOut) verdict.timedOut = true;
            await this.hooks.showVerdict?.(verdict);
          }
        }
        hand.act(action);
      } else {
        await this.hooks.wait?.(this.state.settings.botSpeed);
        const view = hand.viewFor(seat);
        const action = botDecide(view, this.styles[seat], this.rng);
        // The tracker sees only public facts: the bot's position, the price it faced, the board, its action.
        const publicView = hand.viewFor(HERO);
        const legal = hand.legalActions();
        const spot = spotFromView(publicView, seat, !!(legal.raise || legal.bet));
        tracker.observe(seat, spot, hand.board, action.type);
        hand.act(action);
      }
      this.hooks.onChange?.();
    }

    // Results
    for (let i = 0; i < 6; i++) this.stacks[i] = hand.players[i].stack;
    const netBB = hand.result.net[HERO] / BB;
    this.state.hands.push({ ts: Date.now(), session: this.record.id, netBB, mode: this.mode, showdown: hand.result.showdown });
    this.record.hands++;
    this.record.netBB += netBB;
    if (this.bigLossCountdown > 0) this.bigLossCountdown--;
    if (netBB <= -30) this.bigLossCountdown = 10;
    this.button = (this.button + 1) % 6;
    this.state.table = { ...(this.state.table ?? {}), stacks: this.stacks.slice(), button: this.button };

    // Play mode: verdicts are worked out now, after the hand, for the review.
    const review = [];
    for (const r of handReview) review.push(await this._withBusy(r.work));
    this.review = review;
    this.hooks.onChange?.();
    return { hand, review, netBB };
  }

  async _withBusy(fn) {
    await this.hooks.busy?.(true);
    try {
      const t0 = Date.now();
      const out = fn();
      this.timings = [...(this.timings ?? []).slice(-50), Date.now() - t0];
      return out;
    } finally {
      await this.hooks.busy?.(false);
    }
  }

  _judge(snapshot, input, afterBigLoss) {
    const A = analyse(snapshot);
    const extra = { afterBigLoss };
    if (A.opponents.length === 1) {
      const o = A.opponents[0];
      const altStyle = o.style === 'tight' || o.style === 'passive' ? 'loose' : 'tight';
      const w = snapshot.tracker.replayAs(o.seat, altStyle);
      const combos = snapshot.tracker.combos(o.seat, [...A.hole, ...A.board], w);
      if (combos.length) {
        extra.altStyle = altStyle;
        extra.origStyle = o.style;
        extra.altName = o.name;
        extra.altEquity = equity(A.hole, A.board, [combos], { iterations: 3000, seed: 3 }).equity;
      }
    }
    const v = judge(A, input, this.db, extra);
    v.handNo = this.handNo;
    this._recordDecision(v, input, A);
    return v;
  }

  _recordDecision(v, input, A) {
    const d = {
      ts: Date.now(), session: this.record.id, hand: this.handNo, mode: this.mode,
      street: v.street, position: v.position, facingBet: A.toCall > 0,
      action: v.chosen.type, best: v.best.type, lostBB: Math.round(v.lostBB * 100) / 100,
      correct: v.correct, mistake: v.mistake, label: v.label,
      estimate: input.estimate ?? null, equity: Math.round(v.equity * 1000) / 1000,
      confidence: input.confidence ?? null, reasons: input.reasons ?? [],
      afterBigLoss: !!v.tags.includes('state:after-big-loss'),
      betFrac: v.betFrac, bestFrac: v.bestFrac,
    };
    this.state.decisions.push(d);
    this.sessionDecisions.push(d);
    this.record.decisions++;
  }

  hintLevel() {
    const o = this.state.settings.hintOverride;
    if (o != null) return o;
    const ds = this.state.decisions;
    const recent = ds.slice(-200);
    if (ds.length < 30) return 3;
    const score = recent.reduce((s, d) => s + (d.correct ? 100 : 100 * Math.exp(-d.lostBB / 3)), 0) / recent.length;
    if (score >= 88 && ds.length >= 300) return 0;
    if (score >= 80 && ds.length >= 150) return 1;
    if (score >= 70 && ds.length >= 60) return 2;
    return 3;
  }

  end() {
    this.record.end = Date.now();
    const ds = this.sessionDecisions;
    this.record.score = ds.length ? ds.reduce((s, d) => s + (d.correct ? 100 : 100 * Math.exp(-d.lostBB / 3)), 0) / ds.length : null;
    this.state.sessions.push(this.record);
    return this.record;
  }
}

function cloneTracker(t) {
  const c = new RangeTracker();
  for (const [seat, r] of t.ranges) c.ranges.set(seat, { style: r.style, weights: r.weights, history: r.history.slice() });
  return c;
}

/** Turn 'allin' or loose input into an exact legal action. */
export function normalise(action, legal) {
  if (action.type === 'allin') {
    if (legal.raise) return { type: 'raise', amount: legal.raise.max };
    if (legal.bet) return { type: 'bet', amount: legal.bet.max };
    return { type: 'call' };
  }
  if (action.type === 'bet' || action.type === 'raise') {
    const r = legal.raise || legal.bet;
    const amount = Math.max(r.min, Math.min(r.max, Math.round(action.amount)));
    return { type: legal.raise ? 'raise' : 'bet', amount };
  }
  if (action.type === 'fold' && !legal.fold) return { type: 'check' };
  if (action.type === 'check' && !legal.check) return { type: 'fold' };
  return { type: action.type };
}
