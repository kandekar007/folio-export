const CACHE_NAME = 'folio-archival-v19';
const ASSETS = [
  './',
  './index.html',
  './mr/',
  './hi/',
  './es/',
  './fr/',
  './de/',
  './ar/',
  './styles.css',
  './landing.css',
  './favicon.svg',
  './favicon.ico',
  './site.webmanifest',
  './js/zip.js',
  './js/apple-health.js',
  './js/mbox-stream.js',
  './js/social-parsers.js',
  './js/parsers.js',
  './js/samples.js',
  './js/i18n.js',
  './js/pdf.js',
  './js/exporters.js',
  './js/app.js',
  './stats/',
  './stats/index.html',
  './stats/stats.css',
  './js/stats-config.js',
  './js/stats.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
