// GeoSick service worker. It saves the app for offline use. The image models are kept in IndexedDB by
// services/offlineModelStorage.ts, and the mood model in a cache owned by Transformers.js.
const CACHE_PREFIX = 'geosick-offline-';
const CACHE_NAME = `${CACHE_PREFIX}v2`;
const SHELL = ['/', '/favicon.svg', '/manifest.json',
  '/models/geosick_environmental_model_classes.json', '/models/geosick_clinical_model_classes.json'];
const TAILWIND = 'https://cdn.tailwindcss.com/';
// Static files from other sites. Calls that carry the user's position or account are never saved.
const CDN_HOSTS = ['cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'unpkg.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const manifest = await (await fetch('/asset-manifest.json', { cache: 'no-store' })).json();
    const built = Object.values(manifest).flatMap((entry) => [entry.file, ...(entry.css || []), ...(entry.assets || [])]);
    await cache.addAll([...SHELL, ...new Set(built.map((file) => `/${file}`))]);
    await cache.put(TAILWIND, await fetch(TAILWIND, { mode: 'no-cors' })).catch(() => {});
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

const save = async (request, response) => {
  if (response.ok || response.type === 'opaque') await (await caches.open(CACHE_NAME)).put(request, response.clone());
  return response;
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    // Network first, so a new deployment shows up; the saved page is the offline fallback
    event.respondWith(fetch(request).catch(() => caches.match('/')));
    return;
  }
  const isBuiltFile = url.origin === self.location.origin && !url.pathname.endsWith('.onnx') && url.pathname !== '/asset-manifest.json';
  if (isBuiltFile || CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(caches.match(request).then((hit) => hit || fetch(request).then((response) => save(request, response))));
  }
});
