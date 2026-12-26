// Hold'em Coach: screens and wiring. All poker logic lives in the engine, model, coach and tracker modules.
import { setPreflopData } from './model.js';
import { Session, BB, HERO } from './session.js';
import { load, save, exportText, importText, emptyState } from './storage.js';
import { computeStats, sessionLesson, LEVELS } from './tracker.js';
import { reasonsFor, REASONS, bbStr, pctStr } from './coach.js';
import { STYLES } from './styles.js';
import { rankOf, suitOf, RANKS } from './cards.js';

const $app = document.getElementById('app');
const app = {
  state: load(),
  db: [],
  topics: [],
  screen: 'home',
  session: null,
  t: null, // table UI state
  busy: false,
  libTopic: null,
  flash: null,
};

// ---------- utils ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const B = (chips) => bbStr(chips, BB);
const nBB = (chips) => { const x = Math.round((chips / BB) * 10) / 10; return `${x}`; };
const SUIT = ['♣', '♦', '♥', '♠'];
function cardHTML(c, size = '') {
  const r = RANKS[rankOf(c)].replace('T', '10');
  const s = suitOf(c);
  return `<div class="pc ${size} ${s === 1 || s === 2 ? 'r' : ''}" aria-label="${r}${'cdhs'[s]}">${r}${SUIT[s]}</div>`;
}
const icon = {
  back: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  home: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 11l9-7 9 7v9H3z"/></svg>',
  drills: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h6v6H9z"/></svg>',
  tracker: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  library: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5h7v15H4zM13 5h7v15h-7z"/></svg>',
  settings: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>',
};

function persist() {
  try { save(app.state); } catch (e) { app.flash = `Couldn't save: ${e.message}`; }
}

// ---------- boot ----------
async function boot() {
  try {
    const [pre, idx] = await Promise.all([fetch('preflop.json').then((r) => r.json()), fetch('coach-index.json').then((r) => r.json())]);
    setPreflopData(pre);
    const files = await Promise.all(idx.files.map((f) => fetch(f).then((r) => r.json())));
    app.topics = files.map((f) => ({ topic: f.topic, title: f.title, entries: f.entries }));
    app.db = files.flatMap((f) => f.entries.map((e) => ({ ...e, topic: f.topic })));
  } catch (e) {
    $app.innerHTML = `<div class="scroll"><p class="bad">Couldn't load the app's data files (${esc(e.message)}). Open the app once while online.</p></div>`;
    return;
  }
  render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ---------- render ----------
function render() {
  const screens = { home, table, tracker, library, drills, settings, summary };
  let html = screens[app.screen]();
  if (app.busy) html += '<div class="busy" role="status">Working out the maths…</div>';
  $app.innerHTML = html;
  if (app.flash) {
    const f = app.flash;
    app.flash = null;
    setTimeout(() => alert(f), 10);
  }
}

function tabs(active) {
  const t = (id, label) => `<button data-act="go" data-to="${id}" class="${active === id ? 'on' : ''}" aria-current="${active === id ? 'page' : 'false'}">${icon[id]}${label}</button>`;
  return `<nav class="tabs">${t('home', 'Home')}${t('drills', 'Drills')}${t('tracker', 'Tracker')}${t('library', 'Library')}${t('settings', 'Settings')}</nav>`;
}

// ---------- Home ----------
function home() {
  const st = computeStats(app.state);
  const scoreTxt = st.n ? Math.round(st.score) : '–';
  const trend = st.prevScore != null ? Math.round(st.score - st.prevScore) : null;
  const live = app.session && !app.session.record.end;
  return `<div class="screen">
    <div class="top"><div class="brand">Hold'em Coach</div><div class="right">Works offline</div></div>
    <div class="scroll">
      <div class="card">
        <div class="row"><div class="label grow">Decision score</div><div class="tiny muted">Level ${st.level.n} · ${st.level.name}</div></div>
        <div class="row" style="align-items:baseline;gap:10px"><div class="big">${scoreTxt}</div>
          ${trend != null ? `<div class="small ${trend >= 0 ? 'good' : 'bad'}">${trend >= 0 ? '+' : ''}${trend} vs before</div>` : ''}
          <div class="small muted" style="margin-left:auto">Chips ${st.chipsBB >= 0 ? '+' : ''}${Math.round(st.chipsBB)} BB</div></div>
        <p class="tiny" style="color:var(--accent)">${esc(st.warning ?? `${st.n} decisions scored.`)}</p>
      </div>
      ${live ? `<button class="btn primary block" data-act="go" data-to="table">Back to your table (${esc(modeName(app.session.mode))})</button>` : ''}
      <div class="label" style="margin-top:4px">Cash game · 6 players · 100 BB</div>
      <button class="mode-btn primary" data-act="start" data-mode="guided"><b>Guided</b><span>The coach stops you at each key decision</span></button>
      <button class="mode-btn" data-act="start" data-mode="play"><b>Play</b><span>Play freely; review each hand afterwards</span></button>
      <button class="mode-btn" data-act="start" data-mode="pressure"><b>Pressure</b><span>${app.state.settings.timer}-second timer and tougher spots</span></button>
      <div class="card">
        <div class="label">Next drill</div>
        <div style="font-weight:600">${esc(st.nextDrill.drill)}</div>
        <p class="small muted">${esc(st.nextDrill.forType ? `Biggest weakness: ${st.nextDrill.forType}. ` : '')}${esc(st.nextDrill.why)}</p>
      </div>
    </div>${tabs('home')}</div>`;
}
const modeName = (m) => ({ guided: 'Guided', play: 'Play', pressure: 'Pressure' }[m]);

// ---------- Table ----------
function startSession(mode) {
  if (app.session && !app.session.record.end) endSession(false);
  app.t = { pending: null, sheet: null, verdict: null, result: null, reviewOpen: false, running: false, timer: null };
  app.session = new Session({
    mode,
    state: app.state,
    db: app.db,
    hooks: {
      wait: (ms) => sleep(ms),
      onChange: () => { if (app.screen === 'table') render(); },
      busy: async (on) => { app.busy = on; render(); if (on) await sleep(40); },
      heroDecision: (req) => new Promise((resolve) => {
        app.t.pending = { req, resolve };
        const sizes = sizeOptions(req.view);
        app.t.sizeIdx = Math.min(1, sizes.length - 1);
        if (req.key && mode !== 'play') openSheet(req);
        render();
      }),
      showVerdict: (v) => new Promise((res) => { app.t.verdict = { v, res }; render(); }),
    },
  });
  app.screen = 'table';
  nextHand();
}

function nextHand() {
  const s = app.session;
  if (s.heroBusted) { app.t.needRebuy = true; render(); return; }
  app.t.result = null;
  app.t.reviewOpen = false;
  app.t.running = true;
  render();
  s.playHand().then((res) => {
    app.t.running = false;
    app.t.result = res;
    persist();
    render();
  }).catch((e) => {
    app.t.running = false;
    app.flash = `Something went wrong: ${e.message}`;
    console.error(e);
    render();
  });
}

function endSession(go = true) {
  const s = app.session;
  if (!s || s.record.end) return;
  clearTimer();
  s.end();
  const lesson = sessionLesson(s.sessionDecisions, app.db);
  s.record.lesson = lesson.entry ? { lesson: lesson.entry.lesson, rule: lesson.entry.rule, title: lesson.entry.title } : null;
  s.record.focus = lesson.focus;
  persist();
  if (go) app.screen = 'summary';
  render();
}

function lastAction(view, seat) {
  const e = [...view.log].reverse().find((x) => x.seat === seat && x.street === view.street && ['fold', 'check', 'call', 'bet', 'raise', 'sb', 'bb'].includes(x.type));
  if (!e) return '';
  if (e.allIn) return 'All-in';
  return { fold: 'Fold', check: 'Check', call: `Call ${nBB(e.amount)}`, bet: `Bet ${nBB(e.amount)}`, raise: `Raise ${nBB(e.amount)}`, sb: 'SB', bb: 'BB' }[e.type];
}

function table() {
  const s = app.session;
  const h = s.hand;
  if (!h) return `<div class="screen"><div class="scroll"><p>Dealing…</p></div></div>`;
  const v = h.viewFor(HERO);
  const over = h.isOver;
  const reveal = over && h.result.showdown;
  const seatHTML = (p) => {
    if (p.seat === HERO) return '';
    const style = STYLES[s.styles[p.seat]];
    const hole = reveal && !p.folded ? h.players[p.seat].hole : null; // shown only after a showdown
    return `<div class="seat s${p.seat} ${p.folded ? 'folded' : ''} ${v.toAct === p.seat ? 'acting' : ''}">
      <div class="nm"><span>${esc(p.name)}</span><span class="muted">${p.position}</span></div>
      <div class="muted">${style.label} · ${nBB(p.stack)}</div>
      ${hole ? `<div class="backs">${hole.map((c) => cardHTML(c, 'sm')).join('')}</div>` : p.folded ? `<div class="act">Folded</div>` : `<div class="row" style="gap:6px"><div class="backs"><div class="back"></div><div class="back"></div></div><span class="act">${esc(lastAction(v, p.seat))}</span></div>`}
    </div>`;
  };
  const bets = v.players.filter((p) => p.committed > 0 && !over).map((p) => `<div class="bet b${p.seat}">${nBB(p.committed)}</div>`).join('');
  const me = v.players[HERO];
  const board = v.board.map((c) => cardHTML(c)).join('') + Array.from({ length: 5 - v.board.length }, () => '<div class="pc empty"></div>').join('');
  const p = app.t.pending;
  let strip = '';
  if (over) strip = resultBanner(h);
  else if (p && p.req.prompt && s.mode !== 'play') strip = `<div class="strip"><div class="label">Coach · key decision</div><div>${esc(p.req.prompt)}</div></div>`;
  else if (p) strip = `<div class="strip"><div class="muted small">Your turn${p.req.key ? '' : ' · routine spot'}.</div></div>`;
  else strip = `<div class="strip"><div class="muted small">${esc(v.toAct != null ? `${v.players[v.toAct].name} is thinking…` : '…')}</div></div>`;

  return `<div class="screen">
    <div class="top">
      <button class="icon-btn" data-act="go" data-to="home" aria-label="Home (the table stays open)">${icon.back}</button>
      <h1>${modeName(s.mode)} · Hand ${s.handNo}</h1>
      <div class="right">0.5/1 BB <button class="chip" data-act="end-session">End</button></div>
    </div>
    <div class="table-wrap">
      <div class="felt"></div>
      ${v.players.map(seatHTML).join('')}
      ${bets}
      <div class="dealer d${v.button}" aria-label="Dealer button">D</div>
      <div class="center"><div class="pot">Pot <b>${nBB(v.pot)} BB</b></div><div class="board">${board}</div><div class="tiny muted">${v.street === 'preflop' ? 'Before the flop' : v.street[0].toUpperCase() + v.street.slice(1)}</div></div>
      <div class="hero"><div class="row" style="gap:6px">${me.hole.map((c) => cardHTML(c, 'lg')).join('')}</div>
        <div class="who"><b>You · ${me.position}</b> <span class="muted">· ${nBB(me.stack)} BB</span></div></div>
    </div>
    ${strip}
    ${actionBar(v, over)}
    ${app.t.sheet ? sheetHTML() : ''}
    ${app.t.verdict ? verdictOverlay(app.t.verdict.v) : ''}
    ${app.t.reviewOpen ? reviewOverlay() : ''}
  </div>`;
}

function resultBanner(h) {
  const r = h.result;
  const names = (seats) => seats.map((x) => h.players[x].name).join(' & ');
  const lines = r.pots.map((pot, i) => `${r.pots.length > 1 ? (i === 0 ? 'Main pot' : `Side pot ${i}`) + ': ' : ''}${names(pot.winners)} win${pot.winners.length === 1 && pot.winners[0] !== HERO ? 's' : ''} ${nBB(pot.amount)} BB${r.showdown && pot.winners.length ? ` with ${esc(r.hands[pot.winners[0]])}` : ''}`);
  const net = r.net[HERO] / BB;
  return `<div class="result-banner">${lines.map((l) => `<div>${l}</div>`).join('')}
    <div class="${net > 0 ? 'good' : net < 0 ? 'bad' : 'muted'} small">You ${net >= 0 ? '+' : ''}${Math.round(net * 10) / 10} BB this hand. The coach ignores this; it grades decisions.</div></div>`;
}

function sizeOptions(view) {
  const l = view.legal;
  if (!l) return [];
  const r = l.raise || l.bet;
  if (!r) return [];
  const me = view.players[HERO];
  const potAfter = view.pot + l.toCall;
  const raises = view.log.filter((e) => e.street === view.street && (e.type === 'bet' || e.type === 'raise')).length;
  let opts;
  if (view.street === 'preflop') {
    if (raises === 0) {
      const limpers = view.log.filter((e) => e.street === 'preflop' && e.type === 'call').length;
      opts = [[`${2.5 + limpers} BB`, (2.5 + limpers) * BB], [`${3 + limpers} BB`, (3 + limpers) * BB], [`${4 + limpers} BB`, (4 + limpers) * BB]];
    } else {
      opts = [['3×', view.currentBet * 3], ['4×', view.currentBet * 4]];
    }
  } else if (l.bet) {
    opts = [['⅓ pot', view.pot / 3], ['½ pot', view.pot / 2], ['¾ pot', view.pot * 0.75], ['Pot', view.pot]];
  } else {
    opts = [['¾ pot', view.currentBet + potAfter * 0.75], ['Pot', view.currentBet + potAfter]];
  }
  const out = [];
  for (const [label, amt] of opts) {
    const to = Math.max(r.min, Math.min(r.max, Math.round(amt)));
    if (to < r.max && !out.some((o) => o.to === to)) out.push({ label, to });
  }
  if (!out.length && r.min < r.max) out.push({ label: 'Min', to: r.min });
  out.push({ label: 'All-in', to: r.max });
  void me;
  return out;
}

function actionBar(v, over) {
  const s = app.session;
  if (over) {
    if (app.t.needRebuy || s.heroBusted) {
      return `<div class="actionbar"><p class="small">You're out of chips. These are play chips: rebuy to keep practising. Your decision score isn't affected.</p>
        <button class="btn primary" data-act="rebuy">Rebuy 100 BB</button></div>`;
    }
    const reviewBtn = s.mode === 'play' && app.t.result?.review?.length ? `<button class="btn" data-act="review">Review (${app.t.result.review.length})</button>` : '';
    return `<div class="actionbar"><div class="main">${reviewBtn}<button class="btn primary" data-act="next">Next hand</button></div></div>`;
  }
  const p = app.t.pending;
  if (!p || app.t.sheet) return `<div class="actionbar"><div class="main"><button class="btn" disabled>Fold</button><button class="btn" disabled>Call</button><button class="btn" disabled>Raise</button></div></div>`;
  const l = p.req.view.legal;
  const sizes = sizeOptions(p.req.view);
  const idx = Math.min(app.t.sizeIdx ?? 0, Math.max(0, sizes.length - 1));
  const sel = sizes[idx];
  const keySheet = p.req.key && s.mode !== 'play';
  if (keySheet) return `<div class="actionbar"><button class="btn primary" data-act="open-sheet">Make your decision</button></div>`;
  return `<div class="actionbar">
    ${sizes.length ? `<div class="sizes">${sizes.map((o, i) => `<button class="${i === idx ? 'on' : ''}" data-act="size" data-i="${i}">${o.label}</button>`).join('')}</div>` : ''}
    <div class="main">
      ${l.fold ? '<button class="btn" data-act="quick" data-type="fold">Fold</button>' : ''}
      ${l.check ? '<button class="btn" data-act="quick" data-type="check">Check</button>' : ''}
      ${l.call ? `<button class="btn" data-act="quick" data-type="call">Call ${nBB(l.toCall)}</button>` : ''}
      ${sel ? `<button class="btn primary" data-act="quick" data-type="${l.raise ? 'raise' : 'bet'}" data-amount="${sel.to}">${sel.label === 'All-in' ? 'All-in' : `${l.raise ? 'Raise to' : 'Bet'} ${nBB(sel.to)}`}</button>` : ''}
    </div></div>`;
}

// ---------- Decision sheet ----------
function openSheet(req) {
  app.t.sheet = { estimate: 50, touched: false, action: null, sizeIdx: null, confidence: null, reasons: [] };
  if (app.session.mode === 'pressure') startTimer();
}

function startTimer() {
  clearTimer();
  const total = app.state.settings.timer * 1000;
  const end = Date.now() + total;
  app.t.deadline = end;
  app.t.total = total;
  app.t.timer = setInterval(() => {
    const left = end - Date.now();
    const bar = document.querySelector('.timer > div');
    const txt = document.querySelector('[data-timer-text]');
    if (bar) bar.style.width = `${Math.max(0, (left / total) * 100)}%`;
    if (txt) txt.textContent = `${Math.max(0, Math.ceil(left / 1000))}s`;
    if (left <= 0) {
      clearTimer();
      const p = app.t.pending;
      if (!p) return;
      const sh = app.t.sheet;
      const l = p.req.view.legal;
      app.t.sheet = null;
      app.t.pending = null;
      p.resolve({ action: { type: l.check ? 'check' : 'fold' }, input: { estimate: sh?.touched ? sh.estimate / 100 : null, confidence: sh?.confidence ?? null, reasons: sh?.reasons ?? [] }, timedOut: true });
    }
  }, 250);
}
function clearTimer() {
  if (app.t?.timer) { clearInterval(app.t.timer); app.t.timer = null; }
}

function sheetHTML() {
  const sh = app.t.sheet;
  const p = app.t.pending;
  const v = p.req.view;
  const l = v.legal;
  const me = v.players[HERO];
  const facing = l.toCall > 0;
  const sizes = sizeOptions(v);
  const pressure = app.session.mode === 'pressure';
  const actions = [];
  if (l.fold) actions.push(['fold', 'Fold']);
  if (l.check) actions.push(['check', 'Check']);
  if (l.call) actions.push(['call', `Call ${nBB(l.toCall)}`]);
  if (l.raise) actions.push(['raise', 'Raise']);
  if (l.bet) actions.push(['bet', 'Bet']);
  const needsSize = sh.action === 'raise' || sh.action === 'bet';
  const ready = sh.action && sh.touched && (!needsSize || sh.sizeIdx != null) && (pressure || sh.confidence != null);
  const boardTxt = v.board.length ? v.board.map((c) => cardHTML(c, 'sm')).join('') : '<span class="tiny muted">no board yet</span>';
  return `<div class="overlay"><div class="sheet" role="dialog" aria-label="Your decision">
    <div class="top" style="flex-direction:column;align-items:stretch;gap:6px">
      <div class="row"><h1 class="grow">Your decision</h1>${pressure ? `<span class="chip" data-timer-text>${Math.max(0, Math.ceil((app.t.deadline - Date.now()) / 1000))}s</span>` : ''}</div>
      <div class="row wrap" style="gap:6px">${me.hole.map((c) => cardHTML(c, 'sm')).join('')}<span class="tiny muted" style="margin:0 4px">on</span>${boardTxt}</div>
      <div class="tiny muted">${me.position} · pot ${nBB(v.pot)} BB · ${facing ? `call ${nBB(l.toCall)} to win ${nBB(v.pot)}` : 'no bet to you'}</div>
      ${pressure ? `<div class="timer"><div style="width:${Math.max(0, ((app.t.deadline - Date.now()) / app.t.total) * 100)}%"></div></div>` : ''}
    </div>
    <div class="scroll" style="gap:18px">
      <div class="q"><div class="row"><h3 class="grow">1. How often do you win?</h3><b style="font-size:26px;color:var(--accent)" data-est>${sh.touched ? `${sh.estimate}%` : '?'}</b></div>
        <input type="range" min="0" max="100" step="1" value="${sh.estimate}" data-input="estimate" aria-label="Your estimated win percentage">
        <div class="row tiny muted" style="justify-content:space-between"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div></div>
      <div class="q"><h3>2. Action</h3><div class="seg">${actions.map(([t, lab]) => `<button class="${sh.action === t ? 'on' : ''}" data-act="sh-action" data-type="${t}">${lab}</button>`).join('')}</div>
        ${needsSize ? `<div class="row wrap">${sizes.map((o, i) => `<button class="chip ${sh.sizeIdx === i ? 'on' : ''}" data-act="sh-size" data-i="${i}">${o.label}${o.label === 'All-in' ? '' : ` · ${nBB(o.to)}`}</button>`).join('')}</div>` : ''}</div>
      <div class="q"><h3>3. How sure are you?${pressure ? ' <span class="muted" style="font-weight:400">(optional)</span>' : ''}</h3><div class="seg">${[0.5, 0.6, 0.7, 0.8, 0.9].map((c) => `<button class="${sh.confidence === c ? 'on' : ''}" data-act="sh-conf" data-c="${c}">${c * 100}%</button>`).join('')}</div></div>
      <div class="q"><h3>4. Why? <span class="muted" style="font-weight:400">Pick any</span></h3><div class="row wrap" style="gap:6px">${reasonsFor(facing).map((r) => `<button class="chip ${sh.reasons.includes(r) ? 'on' : ''}" data-act="sh-reason" data-r="${r}">${sh.reasons.includes(r) ? '✓ ' : ''}${esc(REASONS[r])}</button>`).join('')}</div></div>
    </div>
    <div class="foot"><button class="btn primary" data-act="lock" ${ready ? '' : 'disabled'}>${ready ? 'Lock in and show the maths' : !sh.touched ? 'Move the slider first' : !sh.action ? 'Pick an action' : needsSize && sh.sizeIdx == null ? 'Pick a size' : 'How sure are you?'}</button></div>
  </div></div>`;
}

// ---------- Verdict ----------
function verdictHTML(v, compact = false) {
  const hints = app.session ? app.session.hintLevel() : 3;
  const lost = v.correct ? 'No value lost' : `Costs ${Math.round(v.lostBB * 10) / 10} BB on average`;
  const ranges = v.ranges.map((r) => `<div class="small"><b>${esc(r.name)}</b> <span class="muted">(${STYLES[r.style].label.toLowerCase()}, ${r.position})</span>: about ${Math.round(r.combos)} combinations, ${pctStr(r.percent, 1)} of all hands. ${esc(r.text)}${r.mix ? `<div class="tiny muted" style="margin-top:2px">On this board: strong ${pctStr(r.mix.strong)} · one pair ${pctStr(r.mix.pair)} · big draws ${pctStr(r.mix.draw)} · weak/bluffs ${pctStr(r.mix.air)}</div>` : ''}</div>`).join('');
  const steps = v.steps.map((s, i) => `<div><b>${i + 1}. ${esc(s.title)}.</b> ${esc(s.text)}</div>`).join('');
  const reasons = v.reasonNotes.filter((r) => r.text).map((r) => `<div class="reason"><span class="mark ${r.ok === true ? 'good' : r.ok === false ? 'bad' : 'muted'}">${r.ok === true ? '✓' : r.ok === false ? '✗' : '•'}</span> <b>“${esc(r.label)}.”</b> ${esc(r.text)} <span class="tag ${r.kind}">${r.kind.toUpperCase()}</span></div>`).join('');
  const changes = v.changes.map((c) => `<div class="small">• ${esc(c.text)} <span class="tag ${c.kind}">${c.kind.toUpperCase()}</span></div>`).join('');
  const lessons = v.lessons.map((e) => hints >= 2
    ? `<div class="card"><div class="label">${esc(e.title)}</div><p class="small">${esc(e.explanation)}</p><p class="small"><b>Common mistake.</b> ${esc(e.commonMistake)}</p><p class="small"><b style="color:var(--accent)">Investing lesson.</b> ${esc(e.investingLesson)}</p></div>`
    : `<div class="card"><p class="small"><b style="color:var(--accent)">${esc(e.title)}.</b> ${esc(e.investingLesson)}</p><details><summary class="small">Explain</summary><p class="small">${esc(e.explanation)}</p><p class="small"><b>Common mistake.</b> ${esc(e.commonMistake)}</p></details></div>`).join('');
  return `
    ${v.timedOut ? '<div class="warn">Time ran out, so the app checked or folded for you.</div>' : ''}
    <div class="verdict ${v.correct ? 'ok' : 'no'}">
      <div class="row"><span class="tag ${v.label}">${v.label.toUpperCase()}</span><span class="small ${v.correct ? 'good' : 'bad'}" style="font-weight:600">${lost}</span></div>
      <div class="head">${esc(v.headline)}</div>
      <div class="tiny muted">${esc(v.labelWhy)}</div>
    </div>
    <div class="card"><div class="label">Range assumed</div>${ranges}<p class="tiny muted">Worked out from each player's style and every action they've made this hand. The coach never looks at their cards, and judges you only on what you could know.</p></div>
    <div class="card"><div class="label" style="color:var(--teal)">The maths, step by step</div><div class="steps">${steps}</div></div>
    ${reasons ? `<div class="card"><div class="label" style="color:var(--accent)">Your reasons</div>${reasons}</div>` : ''}
    <div class="card"><div class="label">What would change the answer</div>${changes}</div>
    ${compact ? '' : lessons}`;
}

function verdictOverlay(v) {
  return `<div class="overlay"><div class="sheet" role="dialog" aria-label="Coach verdict">
    <div class="top"><h1>Coach · hand ${v.handNo}, ${v.street === 'preflop' ? 'before the flop' : v.street}</h1><div class="right">Hints: ${['none', 'minimal', 'some', 'full'][app.session.hintLevel()]}</div></div>
    <div class="scroll">${verdictHTML(v)}</div>
    <div class="foot"><button class="btn primary" data-act="continue">Continue hand</button></div>
  </div></div>`;
}

function reviewOverlay() {
  const rv = app.t.result.review;
  return `<div class="overlay"><div class="sheet" role="dialog" aria-label="Hand review">
    <div class="top"><h1>Review · hand ${app.session.handNo}</h1></div>
    <div class="scroll">${rv.map((v, i) => `<details ${i === 0 ? 'open' : ''} class="card"><summary><span class="tag ${v.label}">${v.label.toUpperCase()}</span>&nbsp;<span class="${v.correct ? 'good' : 'bad'}">${v.street}: ${esc(v.headline.split('.')[0])}</span></summary>${verdictHTML(v, true)}</details>`).join('')}</div>
    <div class="foot"><button class="btn" data-act="close-review">Close</button><button class="btn primary" data-act="next">Next hand</button></div>
  </div></div>`;
}

// ---------- Tracker ----------
function tracker() {
  const st = computeStats(app.state);
  const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
  const maxLost = Math.max(0.01, ...st.lostPer100.map((x) => x.per100));
  const spark = st.trend.length >= 2 ? (() => {
    const w = 300, h = 50;
    const pts = st.trend.map((t, i) => `${(i / (st.trend.length - 1)) * w},${h - (t.score / 100) * h}`).join(' ');
    return `<svg viewBox="0 0 ${w} ${h + 4}" width="100%" height="56" role="img" aria-label="Decision score by session"><polyline points="${pts}" fill="none" stroke="#5CC8B0" stroke-width="2.5"/></svg>`;
  })() : '<p class="tiny muted">Finish two sessions to see a trend.</p>';
  const scatter = st.estimates.points.length ? (() => {
    const s = 140;
    const dots = st.estimates.points.map((p) => `<circle cx="${p.actual * s}" cy="${s - p.said * s}" r="3" fill="#F2B544" opacity=".8"/>`).join('');
    return `<svg viewBox="-4 -4 ${s + 8} ${s + 8}" width="150" height="150" role="img" aria-label="Your win estimates against calculated equity"><rect x="0" y="0" width="${s}" height="${s}" fill="none" stroke="#2A3832"/><line x1="0" y1="${s}" x2="${s}" y2="0" stroke="#9AABA3" stroke-dasharray="3 3"/>${dots}</svg>`;
  })() : '';
  return `<div class="screen">
    <div class="top"><h1>Tracker</h1><div class="right">${st.hands} hands · ${st.n} decisions</div></div>
    <div class="scroll">
      ${st.warning ? `<div class="warn">${esc(st.warning)}</div>` : ''}
      <div class="grid2">
        <div class="card"><div class="label">Decision score</div><div class="big">${st.n ? Math.round(st.score) : '–'}</div><div class="tiny good">Level ${st.level.n} · ${st.level.name}</div></div>
        <div class="card"><div class="label">Chips (luck included)</div><div class="big">${st.chipsBB >= 0 ? '+' : ''}${Math.round(st.chipsBB)}</div><div class="tiny muted">BB · not used for scoring</div></div>
      </div>
      <div class="card"><div class="label">Score by session</div>${spark}</div>
      <div class="card"><div class="label">BB lost per 100 hands, by mistake type</div>
        ${st.lostPer100.length ? st.lostPer100.map((x) => `<div><div class="row small"><span class="grow">${esc(x.type)}</span><b>${x.per100.toFixed(1)}</b></div><div class="bar" style="width:${(x.per100 / maxLost) * 100}%"></div></div>`).join('') : '<p class="small muted">No costly mistakes recorded yet.</p>'}
        <p class="tiny muted">Total ${st.totalLostPer100.toFixed(1)} BB per 100 hands, measured against the coach's best action.</p></div>
      <div class="card"><div class="label">Calibration: how sure you were vs how often you were right</div>
        <div class="calib">${st.calibration.map((c) => `<span>Said ${c.confidence * 100}%</span><div class="track">${c.right != null ? `<div class="fill" style="width:${c.right * 100}%"></div>` : ''}<div class="tick" style="left:${c.confidence * 100}%"></div></div><span class="muted">${c.right == null ? '–' : pct(c.right)} · ${c.n}</span>`).join('')}</div>
        <p class="tiny muted">White tick = how sure you said you were. Bar = how often your action was right. Last number = how many decisions.</p></div>
      <div class="card"><div class="label">Win % estimate vs calculated equity</div>
        <div class="row" style="align-items:flex-start;gap:12px">${scatter}<p class="small">${st.estimates.n ? `On average you guess <b>${Math.abs(Math.round(st.estimates.bias * 100))} points too ${st.estimates.bias >= 0 ? 'high' : 'low'}</b>, and you're off by ${Math.round(st.estimates.absError * 100)} points either way. Dots on the dashed line are perfect guesses; dots above it are too high.` : 'Estimates come from Guided and Pressure mode.'}</p></div></div>
      <div class="grid2">
        <div class="card"><div class="label">Folding discipline</div><p class="small">${st.folding.n ? `<b>${pct(st.folding.rate)}</b> of the ${st.folding.n} folds you should have made` : 'No clear folds yet'}</p></div>
        <div class="card"><div class="label">After big losses</div><p class="small">${st.tilt.n ? `Score <b>${Math.round(st.tilt.after)}</b> vs ${Math.round(st.tilt.normal ?? 0)} normally (${st.tilt.n} decisions)` : 'No big losses (30+ BB) yet'}</p></div>
        <div class="card"><div class="label">Bet sizing</div><p class="small">${st.sizing.n ? `Your bets average <b>${pct(st.sizing.avgFrac)}</b> of the pot${st.sizing.avgBestFrac != null ? `; the coach's best sizes average ${pct(st.sizing.avgBestFrac)}` : ''}. ${st.sizing.mistakes} sizing mistakes.` : 'No bets or raises scored yet'}</p></div>
        <div class="card"><div class="label">Confidence</div><p class="small">${st.avgConf != null ? `You feel <b>${pct(st.avgConf)}</b> sure on average and you're right <b>${pct(st.hitRate)}</b> of the time.` : 'Pick a confidence in Guided mode.'}</p></div>
      </div>
      <div class="card"><div class="label">Top 3 weaknesses</div>
        ${st.weaknesses.length ? st.weaknesses.map((w, i) => `<p class="small"><b>${i + 1}. ${esc(w.type)}</b> <span class="muted">${esc(w.detail)}</span></p>`).join('') : '<p class="small muted">Not enough data yet.</p>'}
        <div class="hr"></div>
        <p class="small"><b>Next drill:</b> ${esc(st.nextDrill.drill)}. <span class="muted">${esc(st.nextDrill.why)}</span></p>
      </div>
      ${lastSessionCard()}
    </div>${tabs('tracker')}</div>`;
}

function lastSessionCard() {
  const last = [...app.state.sessions].reverse().find((s) => s.lesson);
  if (!last) return '';
  return `<div class="card"><div class="label">End of last session</div>
    <p class="small"><b class="good">Poker lesson.</b> ${esc(last.lesson.lesson)}</p>
    <p class="small"><b style="color:var(--accent)">Investing rule.</b> ${esc(last.lesson.rule)}</p></div>`;
}

// ---------- Summary ----------
function summary() {
  const s = app.session;
  const r = s.record;
  return `<div class="screen">
    <div class="top"><h1>Session over</h1></div>
    <div class="scroll">
      <div class="grid2">
        <div class="card"><div class="label">Decision score</div><div class="big">${r.score != null ? Math.round(r.score) : '–'}</div><div class="tiny muted">${r.decisions} scored decisions</div></div>
        <div class="card"><div class="label">Chips</div><div class="big">${r.netBB >= 0 ? '+' : ''}${Math.round(r.netBB)}</div><div class="tiny muted">BB over ${r.hands} hands · luck included</div></div>
      </div>
      ${r.decisions < 30 ? `<div class="warn">${r.decisions} decisions is a small sample. One session says little; the trend over many does.</div>` : ''}
      ${r.focus ? `<div class="card"><div class="label">Costliest pattern this session</div><p>${esc(r.focus)}</p></div>` : ''}
      ${r.lesson ? `<div class="card"><div class="label">One poker lesson</div><p>${esc(r.lesson.lesson)}</p></div>
      <div class="card"><div class="label">One investing rule</div><p>${esc(r.lesson.rule)}</p></div>` : ''}
      <button class="btn primary block" data-act="go" data-to="home">Done</button>
      <button class="btn block" data-act="go" data-to="tracker">Open tracker</button>
    </div></div>`;
}

// ---------- Library ----------
function library() {
  const t = app.topics.find((x) => x.topic === app.libTopic);
  if (t) {
    return `<div class="screen"><div class="top"><button class="icon-btn" data-act="lib" data-topic="" aria-label="All topics">${icon.back}</button><h1>${esc(t.title)}</h1></div>
      <div class="scroll">${t.entries.map((e) => `<div class="card"><div class="label">${esc(e.title)}</div><p class="small">${esc(e.explanation)}</p><p class="small"><b>Common mistake.</b> ${esc(e.commonMistake)}</p><p class="small"><b style="color:var(--accent)">Investing lesson.</b> ${esc(e.investingLesson)}</p><p class="tiny muted">Shown when: ${esc([...(e.when?.all ?? []), ...(e.when?.any ?? []).map((x) => `${x}?`)].join(', '))}</p></div>`).join('')}</div>${tabs('library')}</div>`;
  }
  return `<div class="screen"><div class="top"><h1>Library</h1><div class="right">${app.db.length} entries</div></div>
    <div class="scroll">
      <div class="card"><div class="label">How the coach works</div>
        <p class="small">Every number is calculated by the app: pot odds, equity (exact where possible, otherwise simulated) and the expected value of each option.</p>
        <p class="small">Opponent ranges come from each bot's style and its actions in the hand. The coach never sees hidden cards and never grades you on how the hand turned out.</p>
        <p class="small"><span class="tag maths">MATHS</span> = pot odds against equity with the stated range. <span class="tag judgement">JUDGEMENT</span> = depends on how opponents react or on a chart; the model estimates this.</p>
        <p class="small">You can edit the entries in <code>data/coach/*.json</code>.</p></div>
      ${app.topics.map((t) => `<button class="mode-btn" data-act="lib" data-topic="${esc(t.topic)}"><b>${esc(t.title)}</b><span>${t.entries.length} entries</span></button>`).join('')}
    </div>${tabs('library')}</div>`;
}

// ---------- Drills ----------
function drills() {
  const later = [
    ['Trade the Hand', 'Buy, add, trim or sell a stake as its price changes with each card.'],
    ['Size It', 'Manage a bankroll through repeated bets.'],
    ['Price It', 'Timed pot odds.'],
    ['Read the Range', 'Update probabilities as opponents act.'],
  ];
  return `<div class="screen"><div class="top"><h1>Drills</h1></div>
    <div class="scroll">
      <p class="small muted">These use the same coach and tracker. They're coming in the next builds, one at a time.</p>
      ${later.map(([t, d]) => `<div class="card" style="opacity:.7"><div class="row"><b class="grow">${t}</b><span class="tiny muted">Coming soon</span></div><p class="small muted">${d}</p></div>`).join('')}
      <button class="mode-btn primary" data-act="start" data-mode="guided"><b>Meanwhile: Guided mode</b><span>Every key decision is coached and scored</span></button>
    </div>${tabs('drills')}</div>`;
}

// ---------- Settings ----------
function settings() {
  const s = app.state.settings;
  const opt = (name, value, cur, label) => `<button class="${cur === value ? 'on' : ''}" data-act="set" data-k="${name}" data-v="${value}">${label}</button>`;
  return `<div class="screen"><div class="top"><h1>Settings</h1></div>
    <div class="scroll">
      <div class="card"><div class="label">Backup</div>
        <p class="small">Your progress is saved on this phone only. Export a backup now and then, and keep it in Files, iCloud Drive or Google Drive.</p>
        <div class="row"><button class="btn grow" data-act="export">Export backup</button>
        <label class="btn grow" style="cursor:pointer">Import backup<input type="file" accept="application/json,.json" data-input="import" style="display:none"></label></div></div>
      <div class="card"><div class="label">Pressure timer</div><div class="seg">${[10, 15, 20, 30].map((t) => opt('timer', t, s.timer, `${t}s`)).join('')}</div></div>
      <div class="card"><div class="label">Bot speed</div><div class="seg">${opt('botSpeed', 250, s.botSpeed, 'Fast')}${opt('botSpeed', 700, s.botSpeed, 'Normal')}${opt('botSpeed', 1200, s.botSpeed, 'Slow')}</div></div>
      <div class="card"><div class="label">Coach hints</div><div class="seg">${opt('hintOverride', 'auto', s.hintOverride ?? 'auto', 'Auto')}${opt('hintOverride', 3, s.hintOverride, 'Full')}${opt('hintOverride', 2, s.hintOverride, 'Some')}${opt('hintOverride', 1, s.hintOverride, 'Few')}${opt('hintOverride', 0, s.hintOverride, 'None')}</div>
        <p class="tiny muted">Auto reduces hints as your score improves: ${LEVELS.map((l) => `${l.name} ${['none', 'few', 'some', 'full'][l.hints]}`).join(' · ')}.</p></div>
      <div class="card"><div class="label">Reset</div><p class="small">Deletes all progress on this phone. Export a backup first if you want to keep it.</p><button class="btn" data-act="reset" style="color:var(--bad)">Delete all progress</button></div>
      <p class="tiny muted">Play chips only. No accounts, no tracking, no network needed after the first visit.</p>
    </div>${tabs('settings')}</div>`;
}

// ---------- events ----------
$app.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const d = el.dataset;
  const t = app.t;
  switch (d.act) {
    case 'go': app.screen = d.to; render(); window.scrollTo(0, 0); break;
    case 'start': startSession(d.mode); break;
    case 'next': if (t.reviewOpen) t.reviewOpen = false; nextHand(); break;
    case 'review': t.reviewOpen = true; render(); break;
    case 'close-review': t.reviewOpen = false; render(); break;
    case 'rebuy': app.session.rebuyHero(); t.needRebuy = false; persist(); nextHand(); break;
    case 'end-session': if (confirm('End this session and see your summary?')) endSession(); break;
    case 'size': t.sizeIdx = Number(d.i); render(); break;
    case 'quick': {
      const p = t.pending;
      if (!p) return;
      t.pending = null;
      p.resolve({ action: { type: d.type, amount: d.amount ? Number(d.amount) : undefined }, input: {} });
      break;
    }
    case 'open-sheet': openSheet(t.pending.req); render(); break;
    case 'sh-action': t.sheet.action = d.type; render(); break;
    case 'sh-size': t.sheet.sizeIdx = Number(d.i); render(); break;
    case 'sh-conf': t.sheet.confidence = Number(d.c); render(); break;
    case 'sh-reason': {
      const r = t.sheet.reasons;
      t.sheet.reasons = r.includes(d.r) ? r.filter((x) => x !== d.r) : [...r, d.r];
      render();
      break;
    }
    case 'lock': {
      const sh = t.sheet;
      const p = t.pending;
      if (!p) return;
      clearTimer();
      let action = { type: sh.action };
      if (sh.action === 'raise' || sh.action === 'bet') action.amount = sizeOptions(p.req.view)[sh.sizeIdx].to;
      t.sheet = null;
      t.pending = null;
      p.resolve({ action, input: { estimate: sh.estimate / 100, confidence: sh.confidence, reasons: sh.reasons } });
      break;
    }
    case 'continue': { const v = t.verdict; t.verdict = null; persist(); v.res(); render(); break; }
    case 'lib': app.libTopic = d.topic || null; render(); break;
    case 'set': {
      let v = d.v;
      if (d.k === 'hintOverride') v = v === 'auto' ? null : Number(v);
      else v = Number(v);
      app.state.settings[d.k] = v;
      persist();
      render();
      break;
    }
    case 'export': doExport(); break;
    case 'reset':
      if (confirm('Delete all progress on this phone? This cannot be undone.')) {
        app.state = emptyState();
        app.session = null;
        persist();
        render();
      }
      break;
  }
});

$app.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.dataset.input === 'estimate' && app.t?.sheet) {
    app.t.sheet.estimate = Number(el.value);
    const first = !app.t.sheet.touched;
    app.t.sheet.touched = true;
    const lab = document.querySelector('[data-est]');
    if (lab) lab.textContent = `${el.value}%`;
    if (first) {
      // Re-render once so the button state updates, keeping the slider value.
      render();
    }
  }
});

$app.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.dataset.input === 'import' && el.files?.[0]) {
    try {
      const text = await el.files[0].text();
      const s = importText(text);
      if (!confirm(`Replace progress on this phone with this backup (${s.decisions.length} decisions, ${s.hands.length} hands)?`)) return;
      app.state = s;
      app.session = null;
      persist();
      app.flash = 'Backup restored.';
      render();
    } catch (e) {
      alert(`Import failed: ${e.message}`);
    }
  }
});

async function doExport() {
  const text = exportText(app.state);
  const name = `holdem-coach-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([text], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: "Hold'em Coach backup" }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

window.addEventListener('pagehide', persist);
window.__app = app;
boot();
