// Caches the whole app so it works offline.
const VERSION = 'flat-c65e62f40b';
const FILES = ["./", "app.js", "bankroll.json", "bet-sizing.json", "biases.json", "bluffing.json", "bots.js", "cards.js", "coach-index.json", "coach.js", "evaluator.js", "game.js", "general.json", "icon-180.png", "icon-192.png", "icon-512-maskable.png", "icon-512.png", "index.html", "manifest.webmanifest", "model.js", "odds.js", "outs-equity.json", "position.json", "pot-odds.json", "preflop.json", "rangeTracker.js", "ranges.js", "ranges.json", "session.js", "starting-hands.json", "storage.js", "styles.css", "styles.js", "tracker.js"];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => { if (e.request.method !== 'GET') return; e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request))); });
