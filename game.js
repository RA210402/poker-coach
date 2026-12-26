// No-limit Texas Hold'em hand engine.
// All amounts are integer chips. Default table: small blind 5, big blind 10, so 1 BB = 10 chips.
import { fullDeck, shuffle, parseCards } from './cards.js';
import { evaluate, describe } from './evaluator.js';

export const STREETS = ['preflop', 'flop', 'turn', 'river'];

// Position names by table size, listed from the button clockwise.
const POSITION_NAMES = {
  2: ['BTN', 'BB'],
  3: ['BTN', 'SB', 'BB'],
  4: ['BTN', 'SB', 'BB', 'UTG'],
  5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
  6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
  7: ['BTN', 'SB', 'BB', 'UTG', 'LJ', 'HJ', 'CO'],
  8: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'LJ', 'HJ', 'CO'],
  9: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO'],
  10: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'UTG+2', 'MP', 'LJ', 'HJ', 'CO'],
};

export class Hand {
  /**
   * @param {object} opts
   * @param {{id:string,name?:string,stack:number}[]} opts.players  seats in clockwise order; stack > 0
   * @param {number} opts.button  index of the button seat
   * @param {number} [opts.sb=5] @param {number} [opts.bb=10]
   * @param {function} [opts.rng] random source for the shuffle
   * @param {Object<number,string|string[]>} [opts.holeCards] preset hole cards by seat (tests, drills)
   * @param {string|string[]} [opts.board] preset board cards, in dealing order
   */
  constructor(opts) {
    const { players, button, sb = 5, bb = 10, rng = Math.random } = opts;
    if (players.length < 2 || players.length > 10) throw new Error('2 to 10 players');
    if (players.some((p) => !(p.stack > 0))) throw new Error('Every seated player needs chips');
    this.sb = sb;
    this.bb = bb;
    this.button = button;
    this.n = players.length;
    this.players = players.map((p, seat) => ({
      id: p.id, name: p.name ?? p.id, seat,
      startStack: p.stack, stack: p.stack,
      hole: [], folded: false, allIn: false,
      committed: 0, // this street
      total: 0, // whole hand
      acted: false, // acted since the last full bet/raise
      lastFullBetSeen: -1, // fullBetLevel when this player last acted this street
    }));
    const names = POSITION_NAMES[this.n];
    for (let i = 0; i < this.n; i++) this.players[(button + i) % this.n].position = names[i];

    // Deck: remove preset cards, shuffle the rest.
    const presetHole = {};
    for (const [seat, cards] of Object.entries(opts.holeCards ?? {})) presetHole[seat] = parseCards(cards);
    const presetBoard = opts.board ? parseCards(opts.board) : [];
    const used = new Set([...Object.values(presetHole).flat(), ...presetBoard]);
    if (used.size !== Object.values(presetHole).flat().length + presetBoard.length) throw new Error('Duplicate preset card');
    this.deck = shuffle(fullDeck().filter((c) => !used.has(c)), rng);
    this.presetBoard = presetBoard;
    this.presetHole = presetHole;

    this.board = [];
    this.street = 'preflop';
    this.log = [];
    this.isOver = false;
    this.result = null;
    this.toAct = null;
    this.start();
  }

  // ---------- setup ----------
  _draw() {
    return this.deck.pop();
  }

  seatAfter(seat) {
    return (seat + 1) % this.n;
  }

  get sbSeat() {
    return this.n === 2 ? this.button : (this.button + 1) % this.n;
  }

  get bbSeat() {
    return this.n === 2 ? (this.button + 1) % this.n : (this.button + 2) % this.n;
  }

  start() {
    for (const p of this.players) {
      p.hole = this.presetHole[p.seat] ? this.presetHole[p.seat].slice() : [this._draw(), this._draw()];
    }
    this._post(this.sbSeat, this.sb, 'sb');
    this._post(this.bbSeat, this.bb, 'bb');
    // Players must call the full big blind even if the big blind is short.
    this.currentBet = this.bb;
    this.fullBetLevel = this.bb;
    this.lastRaiseSize = this.bb;
    this.toAct = this._nextToAct(this.bbSeat);
    this._afterAction();
  }

  _post(seat, amount, kind) {
    const p = this.players[seat];
    const paid = Math.min(amount, p.stack);
    p.stack -= paid;
    p.committed += paid;
    p.total += paid;
    if (p.stack === 0) p.allIn = true;
    this.log.push({ type: kind, seat, amount: paid, street: 'preflop' });
  }

  // ---------- queries ----------
  get pot() {
    return this.players.reduce((s, p) => s + p.total, 0);
  }

  activePlayers() {
    return this.players.filter((p) => !p.folded);
  }

  _canStillAct(p) {
    return !p.folded && !p.allIn;
  }

  _nextToAct(fromSeat) {
    for (let i = 1; i <= this.n; i++) {
      const p = this.players[(fromSeat + i) % this.n];
      if (this._canStillAct(p) && (!p.acted || p.committed < this.currentBet)) return p.seat;
    }
    return null;
  }

  toCall(seat = this.toAct) {
    const p = this.players[seat];
    return Math.min(this.currentBet - p.committed, p.stack);
  }

  /**
   * Legal actions for the player to act. Amounts for bet and raise are "to" totals
   * for this street, i.e. what the player's street commitment becomes.
   */
  legalActions() {
    if (this.isOver || this.toAct === null) return null;
    const p = this.players[this.toAct];
    const owe = this.currentBet - p.committed;
    const maxTo = p.committed + p.stack;
    const a = { seat: p.seat, toCall: Math.min(owe, p.stack), fold: owe > 0, check: owe <= 0, call: owe > 0, bet: null, raise: null };
    // Others who can still respond; if nobody can, betting more is pointless and not allowed.
    const othersLive = this.players.some((o) => o.seat !== p.seat && this._canStillAct(o));
    if (this.currentBet === 0) {
      if (othersLive && p.stack > 0) a.bet = { min: Math.min(this.bb, maxTo), max: maxTo };
    } else {
      const reopened = p.lastFullBetSeen < this.fullBetLevel;
      if (maxTo > this.currentBet && reopened && othersLive) {
        a.raise = { min: Math.min(this.currentBet + this.lastRaiseSize, maxTo), max: maxTo };
      }
    }
    return a;
  }

  // ---------- actions ----------
  /**
   * @param {{type:'fold'|'check'|'call'|'bet'|'raise'|'allin', amount?:number}} action
   *   amount for bet/raise = street total ("raise to"). 'allin' bets, raises or calls with everything.
   */
  act(action) {
    if (this.isOver) throw new Error('Hand is over');
    const legal = this.legalActions();
    const p = this.players[this.toAct];
    let { type, amount } = action;

    if (type === 'allin') {
      const maxTo = p.committed + p.stack;
      if (legal.raise) { type = 'raise'; amount = maxTo; }
      else if (legal.bet) { type = 'bet'; amount = maxTo; }
      else if (legal.call) type = 'call';
      else throw new Error('All-in not possible: nothing to bet into');
    }

    switch (type) {
      case 'fold':
        if (!legal.fold) throw new Error('Cannot fold: nothing to call (check instead)');
        p.folded = true;
        break;
      case 'check':
        if (!legal.check) throw new Error('Cannot check facing a bet');
        break;
      case 'call': {
        if (!legal.call) throw new Error('Nothing to call');
        this._commit(p, legal.toCall);
        break;
      }
      case 'bet':
      case 'raise': {
        const range = type === 'bet' ? legal.bet : legal.raise;
        if (!range) throw new Error(`Cannot ${type} now`);
        if (!Number.isInteger(amount)) throw new Error('Amount must be a whole number of chips');
        const maxTo = range.max;
        if (amount > maxTo) throw new Error(`Maximum is ${maxTo}`);
        if (amount < range.min && amount !== maxTo) throw new Error(`Minimum ${type} is ${range.min}`);
        const increment = amount - this.currentBet;
        this._commit(p, amount - p.committed);
        if (type === 'bet' || increment >= this.lastRaiseSize) {
          // An opening bet always opens the action; a short all-in bet keeps the minimum raise at one big blind.
          // Full bet or raise: sets the new minimum raise and reopens the action.
          this.lastRaiseSize = Math.max(increment, this.bb);
          this.fullBetLevel = amount;
          for (const o of this.players) if (o !== p) o.acted = false;
        } else if (amount - this.fullBetLevel >= this.lastRaiseSize) {
          // Several short all-ins that add up to a full raise also reopen the action.
          this.fullBetLevel = amount;
          for (const o of this.players) if (o !== p) o.acted = false;
        }
        // A short all-in raise does not reopen betting for anyone who has already acted.
        this.currentBet = amount;
        break;
      }
      default:
        throw new Error(`Unknown action ${type}`);
    }
    p.acted = true;
    p.lastFullBetSeen = this.fullBetLevel;
    this.log.push({ type, seat: p.seat, amount: type === 'bet' || type === 'raise' ? amount : type === 'call' ? legal.toCall : 0, street: this.street, allIn: p.allIn });

    this.toAct = this._nextToAct(p.seat);
    this._afterAction();
    return this;
  }

  _commit(p, chips) {
    const paid = Math.min(chips, p.stack);
    p.stack -= paid;
    p.committed += paid;
    p.total += paid;
    if (p.stack === 0) p.allIn = true;
  }

  _afterAction() {
    const live = this.activePlayers();
    if (live.length === 1) return this._finish();
    if (this.toAct !== null) return;
    // Betting round over.
    this._returnUncalled();
    const canBet = live.filter((p) => !p.allIn);
    if (this.street === 'river') return this._finish();
    if (canBet.length <= 1) {
      // No more betting possible: run out the board.
      while (this.board.length < 5) this._dealStreet();
      return this._finish();
    }
    this._dealStreet();
    this.toAct = this._nextToAct(this.button);
    if (this.toAct === null) this._afterAction();
  }

  // An amount nobody else could match goes back to the bettor.
  _returnUncalled() {
    const sorted = this.players.map((p) => p.total).sort((a, b) => b - a);
    const top = this.players.find((p) => p.total === sorted[0]);
    const excess = sorted[0] - sorted[1];
    if (excess > 0) {
      top.total -= excess;
      top.committed -= excess;
      top.stack += excess;
      if (top.stack > 0) top.allIn = false;
      this.log.push({ type: 'uncalled', seat: top.seat, amount: excess, street: this.street });
    }
  }

  _dealStreet() {
    const next = { preflop: 'flop', flop: 'turn', turn: 'river' }[this.street];
    const count = next === 'flop' ? 3 : 1;
    for (let i = 0; i < count; i++) {
      const preset = this.presetBoard[this.board.length];
      this.board.push(preset !== undefined ? preset : this._draw());
    }
    this.street = next;
    this.currentBet = 0;
    this.fullBetLevel = 0;
    this.lastRaiseSize = this.bb;
    for (const p of this.players) {
      p.committed = 0;
      p.acted = false;
      p.lastFullBetSeen = -1;
    }
    this.log.push({ type: 'deal', street: next, cards: this.board.slice() });
  }

  _finish() {
    this.toAct = null;
    this.isOver = true;
    this._returnUncalled();
    const live = this.activePlayers();
    const pots = buildPots(this.players);
    const payouts = new Array(this.n).fill(0);
    const showdown = live.length > 1;
    const scores = {};
    if (showdown) for (const p of live) scores[p.seat] = evaluate([...p.hole, ...this.board]);

    for (const pot of pots) {
      let winners;
      if (!showdown) winners = pot.eligible.slice();
      else {
        const best = Math.max(...pot.eligible.map((s) => scores[s]));
        winners = pot.eligible.filter((s) => scores[s] === best);
      }
      // Odd chips go to the first winner clockwise from the button.
      winners.sort((a, b) => ((a - this.button - 1 + this.n) % this.n) - ((b - this.button - 1 + this.n) % this.n));
      const share = Math.floor(pot.amount / winners.length);
      let odd = pot.amount - share * winners.length;
      pot.winners = winners;
      pot.shares = winners.map(() => share);
      for (let i = 0; i < winners.length; i++) {
        const extra = odd > 0 ? 1 : 0;
        odd -= extra;
        pot.shares[i] += extra;
        payouts[winners[i]] += share + extra;
      }
    }
    for (const p of this.players) p.stack += payouts[p.seat];
    this.result = {
      pots,
      payouts,
      showdown,
      hands: showdown ? Object.fromEntries(live.map((p) => [p.seat, describe(scores[p.seat])])) : {},
      net: this.players.map((p) => p.stack - p.startStack),
    };
    this.log.push({ type: 'end', result: this.result });
  }

  /**
   * What one seat is allowed to know. Bots receive only this, so they can never see hidden cards.
   * Opponents' hole cards appear only after a showdown.
   */
  viewFor(seat) {
    const reveal = this.isOver && this.result?.showdown;
    return {
      seat,
      street: this.street,
      board: this.board.slice(),
      button: this.button,
      sb: this.sb,
      bb: this.bb,
      pot: this.pot,
      currentBet: this.currentBet,
      lastRaiseSize: this.lastRaiseSize,
      toAct: this.toAct,
      legal: this.toAct === seat ? this.legalActions() : null,
      log: this.log.filter((e) => e.type !== 'end').map((e) => ({ ...e })),
      isOver: this.isOver,
      players: this.players.map((p) => ({
        id: p.id, name: p.name, seat: p.seat, position: p.position,
        stack: p.stack, committed: p.committed, total: p.total,
        folded: p.folded, allIn: p.allIn,
        hole: p.seat === seat || (reveal && !p.folded) ? p.hole.slice() : null,
      })),
    };
  }
}

/**
 * Split everyone's total contributions into a main pot and side pots.
 * Folded players' chips are in the pots but they cannot win them.
 * @param {{seat:number,total:number,folded:boolean}[]} players
 * @returns {{amount:number, eligible:number[]}[]}
 */
export function buildPots(players) {
  const remaining = new Map(players.map((p) => [p.seat, p.total]));
  const pots = [];
  let cumulative = 0;
  for (;;) {
    const liveLevels = players.filter((p) => !p.folded && remaining.get(p.seat) > 0).map((p) => remaining.get(p.seat));
    if (liveLevels.length === 0) {
      // Folded money above every live player's total joins the last pot.
      let leftover = 0;
      for (const v of remaining.values()) leftover += v;
      if (leftover > 0 && pots.length) pots[pots.length - 1].amount += leftover;
      break;
    }
    const level = Math.min(...liveLevels);
    let amount = 0;
    for (const p of players) {
      const take = Math.min(remaining.get(p.seat), level);
      amount += take;
      remaining.set(p.seat, remaining.get(p.seat) - take);
    }
    cumulative += level;
    const eligible = players.filter((p) => !p.folded && p.total >= cumulative).map((p) => p.seat);
    pots.push({ amount, eligible });
  }
  // Merge neighbouring layers that the same players can win.
  const merged = [];
  for (const pot of pots) {
    const last = merged[merged.length - 1];
    if (last && last.eligible.join() === pot.eligible.join()) last.amount += pot.amount;
    else merged.push({ ...pot });
  }
  return merged;
}
