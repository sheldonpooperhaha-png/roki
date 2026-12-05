// Krillion service worker: the game works offline and installs to the home screen.
// Same-origin files are served from cache and refreshed in the background, so a new
// version shows up on the next visit. Leaderboard calls (Supabase) always go to the network.
const CACHE = 'krillion-v3';
const CORE = [
  './', 'index.html', 'styles.css', 'retro.css', 'manifest.webmanifest',
  'js/config.js', 'js/prompts-a.js', 'js/prompts-b.js', 'js/prompts-c.js', 'js/prompts-d.js', 'js/prompts-e.js', 'js/prompts-f.js', 'js/bank.js', 'js/net.js',
  'js/fx.js', 'js/app.js', 'js/logbook.js', 'js/modes.js',
  'assets/icon.svg', 'assets/icon-192.png', 'assets/icon-512.png',
  'assets/fonts/vt323.woff2', 'assets/fonts/silkscreen-400.woff2', 'assets/fonts/silkscreen-700.woff2',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin) return; // Supabase and other APIs go straight to the network
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const hit = await cache.match(req, { ignoreSearch: sameOrigin });
    const fresh = fetch(req).then((res) => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; }).catch(() => null);
    if (hit) { e.waitUntil(fresh); return hit; }
    const res = await fresh;
    return res || (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
  }));
});
