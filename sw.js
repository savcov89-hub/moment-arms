const CACHE = 'plecho-sily-3d-v5';
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/muscles.js?v=2',
  './assets/anatomy_forms.css?v=1',
  './assets/anatomy_forms.js?v=3',
  './assets/skeleton.bin',
  './assets/head2.bin',
  './assets/head2.jpg',
  './icons/logo.svg',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(PRECACHE)).catch(() => {}).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  // Network-first so updates appear immediately online, with full cache fallback offline (including CDN Three.js & fonts)
  event.respondWith(
    fetch(req).then(res => {
      if (res && (res.ok || res.type === 'opaque')) {
        const copy = res.clone();
        caches.open(CACHE).then(cache => cache.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: url.origin === self.location.origin }))
  );
});
