const CACHE_NAME = 'xiaotao-shell-__XIAOTAO_SW_VERSION__';
const PRECACHE_URLS = /* __XIAOTAO_PRECACHE__ */ [];
const scope = self.registration.scope;
const scopeSuffix = `:${scope}`;
const scopedCacheName = CACHE_NAME + scopeSuffix;
const indexUrl = new URL('index.html', scope).href;
const scopePath = new URL(scope).pathname;
const indexPath = new URL(indexUrl).pathname;
const precached = new Set(PRECACHE_URLS.map((file) => new URL(file, scope).href));
const shellMatchOptions = { ignoreVary: true };

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(scopedCacheName).then((cache) =>
      cache.addAll(PRECACHE_URLS.map((file) => new Request(new URL(file, scope), { cache: 'reload' })))
    )
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});

function olderScopedCaches(keys) {
  return keys.filter((key) => key.startsWith('xiaotao-shell-') && key.endsWith(scopeSuffix) && key !== scopedCacheName);
}

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then(async (keys) => {
    // Keep the previous assets for another tab that has not refreshed yet.
    await Promise.all(olderScopedCaches(keys).slice(0, -1).map((key) => caches.delete(key)));
    await self.clients.claim();
  }));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('Authorization')) return;

  const url = new URL(request.url);
  const path = url.pathname.toLowerCase();
  if (url.origin !== self.location.origin || !url.href.startsWith(scope) ||
      path.includes('/api/') || path.includes('/v1/') || path.includes('/ws/') ||
      path.endsWith('/health')) return;

  // The active worker serves one shell until its replacement has cached a complete build.
  if (request.mode === 'navigate' && (url.pathname === scopePath || url.pathname === indexPath)) {
    event.respondWith(
      caches.open(scopedCacheName).then(async (cache) => (await cache.match(indexUrl, shellMatchOptions)) || fetch(request))
    );
  } else if (precached.has(url.href)) {
    // Build files are identical across request modes, including module requests with an Origin header.
    event.respondWith(
      caches.open(scopedCacheName).then(async (cache) => (await cache.match(url.href, shellMatchOptions)) || fetch(request))
    );
  } else if (url.pathname.startsWith(`${scopePath}assets/`) && /-[a-z0-9_-]{8,}\.[a-z]+$/.test(path)) {
    event.respondWith((async () => {
      for (const key of olderScopedCaches(await caches.keys())) {
        const cached = await caches.match(url.href, { ...shellMatchOptions, cacheName: key });
        if (cached) return cached;
      }
      return fetch(request);
    })());
  }
});
