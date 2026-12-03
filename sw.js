// Lightweight Service Worker for Xiaotao PWA Shell (Stale-While-Revalidate).
// Strictly skips all external APIs, DeepSeek requests, WebSockets, and non-GET requests.

const CACHE_NAME = 'xiaotao-shell-v3';

const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles/main.css',
  './src/app.js',
  './src/config/scenes.js',
  './src/config/persona.js',
  './src/core/events.js',
  './src/core/sceneKernel.js',
  './src/core/memoryStore.js',
  './src/core/archiveCrypto.js',
  './src/core/catchupPlanner.js',
  './src/adapters/modelAdapter.js',
  './src/adapters/deepseekText.js',
  './src/adapters/realtimeVoice.js',
  './src/adapters/wsBackend.js',
  './src/runtime/ambientAudio.js',
  './src/runtime/diagnostics.js',
  './src/runtime/playbackEngine.js',
  './src/runtime/vadDetector.js',
  './src/runtime/voiceRecorder.js',
  './src/stage/avatarDriver.js',
  './src/stage/chibi25dDriver.js',
  './src/stage/lipSync.js',
  './src/stage/vrmDriver.js',
  './src/ui/stageView.js',
  './src/ui/chatView.js',
  './src/ui/drawerView.js',
  './src/ui/nfcCardTool.js',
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

  // Strictly skip non-HTTP(S) schemes (e.g. ws:, wss:, chrome-extension:)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return true;
  }

  // Strictly skip all cross-origin requests (DeepSeek API, external weather/CDN, etc.)
  if (url.origin !== self.location.origin) {
    return true;
  }

  // Strictly skip any API / WebSocket / health / DeepSeek endpoints even on same origin
  const lowerPath = url.pathname.toLowerCase();
  if (
    lowerPath.includes('/api/') ||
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

  // Navigation requests (e.g. ?scene=kitchen-dinner&src=nfc_card): network-aware SWR with index.html fallback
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

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }

        const live = await networkPromise;
        return live || new Response('离线状态下请先联网打开一次以缓存页面外壳。', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
    );
    return;
  }

  // Same-origin static assets: Stale-While-Revalidate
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
