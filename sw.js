// Lightweight Service Worker for V4 Embodied Companion PWA Shell (Stale-While-Revalidate).
// Strictly skips all external APIs, DeepSeek requests, WebSockets, and non-GET requests.
// Compatible with Vite hashed asset bundles in dist/assets/.

const CACHE_NAME = 'xiaotao-shell-v4';

const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/xiaotao-idle.webp',
  './assets/xiaotao-idle.jpg',
  './assets/xiaotao-towel.webp',
  './assets/xiaotao-towel.jpg',
  './assets/xiaotao-soft.webp',
  './assets/xiaotao-soft.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

function shouldBypassRequest(request) {
  if (!request || request.method !== 'GET') return true;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return true;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return true;
  }

  if (url.origin !== self.location.origin) {
    return true;
  }

  const lowerPath = url.pathname.toLowerCase();
  if (
    lowerPath.includes('/api/') ||
    lowerPath.includes('/v1/') ||
    lowerPath.includes('/ws/') ||
    lowerPath.includes('/deepseek') ||
    lowerPath.endsWith('/health')
  ) {
    return true;
  }

  return false;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (shouldBypassRequest(request)) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached =
          (await cache.match(request, { ignoreSearch: true })) ||
          (await cache.match('./index.html'));

        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === 'basic') {
              cache.put('./index.html', response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => null);

        const live = await networkPromise;
        if (live) return live;
        if (cached) return cached;

        return new Response('离线状态下请先联网打开一次以缓存页面外壳。', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);

      const networkPromise = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }

      const live = await networkPromise;
      return live || new Response('', { status: 504 });
    })
  );
});
