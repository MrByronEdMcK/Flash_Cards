/**
 * StudyCards Service Worker
 * Provides offline caching, standalone desktop/Chromebook PWA support,
 * and Network-First asset loading so code/UI updates appear immediately on reload.
 */

const CACHE_NAME = 'studycards-v26';

const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/main.css',
  './css/components.css',
  './css/study.css',
  './css/responsive.css',
  './js/app.js',
  './js/utils.js',
  './js/models.js',
  './js/storage.js',
  './js/srs.js',
  './js/generalKnowledgeData.js',
  './js/importers.js',
  './js/ankiPackageImporter.js',
  './js/lib/jszip.min.js',
  './js/lib/fzstd.min.js',
  './js/lib/sql-wasm.js',
  './js/lib/sql-wasm.wasm',
  './js/occlusionCanvas.js',
  './js/ui/dashboardView.js',
  './js/ui/studyView.js',
  './js/ui/treeView.js',
  './js/ui/cardEditor.js',
  './js/ui/modal.js',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

// Install: Pre-cache all static assets bypassing browser HTTP disk cache
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        STATIC_ASSETS.map(async (assetUrl) => {
          try {
            const response = await fetch(assetUrl, { cache: 'no-cache' });
            if (response && response.ok) {
              await cache.put(assetUrl, response);
            }
          } catch (err) {
            // Fallback to default cache add if offline during install
            await cache.add(assetUrl).catch(() => {});
          }
        })
      );
    }).then(() => self.skipWaiting())
  );
});

// Activate: Clean up old caches and claim clients immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch: Network-First for app code/styles (so updates show immediately), Cache-First for fonts
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (event.request.method !== 'GET' || !url.protocol.startsWith('http')) {
    return;
  }

  // Google Fonts caching (Cache-First)
  if (url.origin.includes('fonts.googleapis.com') || url.origin.includes('fonts.gstatic.com')) {
    event.respondWith(
      caches.open('studycards-fonts').then((cache) => {
        return cache.match(event.request).then((cached) => {
          if (cached) return cached;
          return fetch(event.request).then((networkResp) => {
            cache.put(event.request, networkResp.clone());
            return networkResp;
          }).catch(() => cached);
        });
      })
    );
    return;
  }

  // App Assets: Network-First with cache: 'no-cache' and offline fallback to Cache Storage
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((networkResp) => {
        if (networkResp && networkResp.status === 200) {
          const respClone = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, respClone);
          });
        }
        return networkResp;
      })
      .catch(() => {
        return caches.match(event.request, { ignoreSearch: true });
      })
  );
});
