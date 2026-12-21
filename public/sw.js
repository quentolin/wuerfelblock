// Offline-Betrieb: Online kommt immer die aktuelle Datei vom Server,
// ohne Netz (oder nach 3 Sekunden ohne Antwort) die zuletzt gespeicherte.
const CACHE = 'wuerfelblock';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'qr.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
  'fonts/barlow-semi-condensed-latin-500-normal.woff2',
  'fonts/barlow-semi-condensed-latin-700-normal.woff2',
  'fonts/kalam-latin-700-normal.woff2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, {cache: 'reload'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // Caches früherer Versionen aufräumen
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('wuerfelblock-')).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.endsWith('/api.php')) return;
  const net = fetch(e.request, {cache: 'no-cache'}).then(async res => {
    if (res.ok) await (await caches.open(CACHE)).put(e.request, res.clone());
    return res;
  });
  e.waitUntil(net.catch(() => {}));
  e.respondWith((async () => {
    try {
      const res = await Promise.race([net, new Promise(done => setTimeout(done, 3000))]);
      if (res && res.ok) return res;
    } catch (err) { /* offline */ }
    return (await caches.match(e.request, {ignoreSearch: true})) || net;
  })());
});
