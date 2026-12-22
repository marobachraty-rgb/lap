/* Opens from the phone's cache first, so Lap works offline.
   Raise the CACHE number on every release: that is what makes phones fetch the new files. They are fetched as one
   complete set in the background and used the next time Lap opens, so old and new files never mix. */
const CACHE = 'lap-2';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'archivo.woff2', 'archivo-ext.woff2', 'playfair.woff2', 'playfair-ext.woff2', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('lap-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  e.respondWith(caches.open(CACHE).then(async c => await c.match(e.request, { ignoreSearch: true }) || fetch(e.request)));
});
