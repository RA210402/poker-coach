// Progress lives in this phone's browser storage. Export/import gives a backup file.
const KEY = 'pokercoach.v1';
const MAX_DECISIONS = 5000;
const MAX_HANDS = 10000;

export function emptyState() {
  return {
    version: 1,
    created: Date.now(),
    settings: { timer: 15, botSpeed: 700, hintOverride: null },
    table: null, // {stacks:[...], button, heroRebuys}
    decisions: [],
    hands: [],
    sessions: [],
  };
}

export function load(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return emptyState();
    return migrate(JSON.parse(raw));
  } catch {
    return emptyState();
  }
}

export function save(state, storage = globalThis.localStorage) {
  state.decisions = state.decisions.slice(-MAX_DECISIONS);
  state.hands = state.hands.slice(-MAX_HANDS);
  storage?.setItem(KEY, JSON.stringify(state));
}

function migrate(s) {
  const base = emptyState();
  if (!s || typeof s !== 'object' || s.version !== 1) throw new Error('Not a Hold\'em Coach backup');
  return { ...base, ...s, settings: { ...base.settings, ...(s.settings ?? {}) } };
}

export function exportText(state) {
  return JSON.stringify({ app: 'holdem-coach', exported: new Date().toISOString(), state }, null, 1);
}

export function importText(text) {
  const parsed = JSON.parse(text);
  if (parsed?.app !== 'holdem-coach') throw new Error("This file isn't a Hold'em Coach backup.");
  const s = migrate(parsed.state);
  if (!Array.isArray(s.decisions) || !Array.isArray(s.hands) || !Array.isArray(s.sessions)) throw new Error('Backup is damaged.');
  return s;
}
