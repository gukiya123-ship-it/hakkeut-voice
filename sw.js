/* 하끝 구술 퀴즈 서비스 워커 v1.1.0 — 앱 껍데기와 pdf.js만 캐시, AI API·음성·Tesseract 요청은 절대 캐시하지 않음 */
const VERSION = '1.1.0';
const CACHE = 'hakkeut-voice-v1.1.0';
const SHELL = [
  './',
  './index.html',
  './styles.css?v=1.1.0',
  './core.js?v=1.1.0',
  './app.js?v=1.1.0',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './tests.html',
  './tests/core.test.js'
];
const CDN_HOSTS = ['cdn.jsdelivr.net'];
const CDN_PRECACHE = [
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs'
];

function cachePut(req, res) {
  if (!res || !(res.ok || res.type === 'opaque')) return;
  caches.open(CACHE).then(function (cache) { cache.put(req, res); }).catch(function () {});
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(SHELL).then(function () {
        return Promise.allSettled(CDN_PRECACHE.map(function (u) {
          return cache.add(new Request(u, { mode: 'cors' }));
        }));
      }).then(function () { return self.skipWaiting(); });
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE && k.indexOf('hakkeut-voice-') === 0; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (event) {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }

  // 같은 출처: 페이지는 네트워크 우선, 자산은 캐시 우선 + 백그라운드 갱신
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      event.respondWith(
        fetch(req).then(function (res) { cachePut(req, res.clone()); return res; })
          .catch(function () { return caches.match('./index.html').then(function (hit) { return hit || caches.match('./'); }); })
      );
      return;
    }
    event.respondWith(
      caches.match(req).then(function (hit) {
        const net = fetch(req).then(function (res) {
          if (res && res.ok) cachePut(req, res.clone());
          return res;
        }).catch(function () { return hit; });
        return hit || net;
      })
    );
    return;
  }

  // pdf.js CDN: 캐시 우선
  if (CDN_HOSTS.indexOf(url.hostname) !== -1) {
    event.respondWith(
      caches.match(req).then(function (hit) {
        return hit || fetch(req).then(function (res) {
          if (res && (res.ok || res.type === 'opaque')) cachePut(req, res.clone());
          return res;
        });
      })
    );
  }
  // APIMaster 등 외부 API 요청은 서비스 워커가 건드리지 않는다(캐시 금지)
});
