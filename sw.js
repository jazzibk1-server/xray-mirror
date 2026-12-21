// Offline support. Big files that never change (libraries, tracking model) are served from cache first;
// everything else tries the network first so updates show up, and falls back to cache when offline.
const CACHE = 'xray-mirror-v1'; // bump when vendor/ or the .task file changes
const SHELL = ['./', 'index.html', 'app.js', 'fit.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'models/anatomy.json', 'models/anatomy.bin', // tracking models are cached when first used: which ones depends on the device
  'vendor/three.module.js', 'vendor/three.core.js', 'vendor/mediapipe/vision_bundle.mjs',
  'vendor/mediapipe/wasm/vision_wasm_internal.js', 'vendor/mediapipe/wasm/vision_wasm_internal.wasm'];
const STATIC = /\/vendor\/|\.task$/;

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const key = url.origin + url.pathname; // ignore ?img= and other query strings; 'no-cache' below = always ask the server, so a new version is never held back by the browser's own cache
  const viaNetwork = () => fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
    return r;
  });
  e.respondWith(STATIC.test(url.pathname)
    ? caches.match(key).then((hit) => hit || viaNetwork())
    : viaNetwork().catch(() => caches.match(key)));
});
