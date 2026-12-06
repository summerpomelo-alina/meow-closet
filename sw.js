/* 喵衣櫥 Service Worker：離線快取 */
const CACHE = 'meowcloset-v6'; // 每次發布新版就把數字加 1，手機才會更新
const CAT_ART = ['c1', 'c2', 'c3', 'c4'].flatMap(c => ['head', 'body', 'paw'].map(k => `./assets/cats/${c}-${k}.jpg`));
const SHELL = [
  './',
  './index.html',
  './style.css',
  './clothes-art.js',
  './app.js',
  './manifest.webmanifest',
  './icons/favicon-64.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  ...CAT_ART,
];

self.addEventListener('install', e => {
  // cache: 'reload'：跳過瀏覽器快取，確保裝進來的是剛發布的新檔案
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 自己網站的檔案：先用網路，失敗再用快取；Claude API 不攔截。字型另外快取。
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.hostname.endsWith('fonts.googleapis.com') || url.hostname.endsWith('fonts.gstatic.com');
  if (!sameOrigin && !isFont) return;
  e.respondWith(
    (sameOrigin ? fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(e.request))
      .then(res => {
        if (res.ok || res.type === 'opaque') {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: sameOrigin }))
  );
});
