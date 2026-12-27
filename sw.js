// Permet de rouvrir le site sans réseau. Les données ne passent jamais par ici.
const CACHE = 'inventaire-v1';
const FICHIERS = ['./', 'config.js', 'app.js', 'style.css', 'icone.svg', 'vendor/zxing-reader.js', 'vendor/zxing_reader.wasm'];
self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE).then(c => c.addAll(FICHIERS.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(l => Promise.all(l.filter(n => n.startsWith('inventaire-') && n !== CACHE).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const garde = await c.match(e.request, { ignoreSearch: true });
    if (garde && e.request.url.includes('/vendor/')) return garde;
    const reseau = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!garde) return reseau;
    reseau.catch(() => {});
    // Réseau d'abord, mais pas plus de 3 secondes d'attente.
    return Promise.race([reseau, new Promise(ok => setTimeout(ok, 3000, garde))]).catch(() => garde);
  })());
});
