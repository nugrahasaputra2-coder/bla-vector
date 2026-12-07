// BLA Vector web — service worker: works offline after the first visit, updates when a new build is published.
// build-web.ps1 fills in VERSION and PRECACHE (JSON array of paths relative to this file).
const VERSION = '0.29.0';
const CORE = `bla-vector-core-${VERSION}`;
const LAZY = 'bla-vector-lazy';
const PRECACHE = [
  "assets/icon.png",
  "assets/logo.svg",
  "assets/panduan.html",
  "index.html",
  "manifest.webmanifest",
  "renderer/css/app.css",
  "renderer/css/bla-tokens.css",
  "renderer/css/theme.css",
  "renderer/index.html",
  "renderer/js/app.js",
  "renderer/js/cmd.js",
  "renderer/js/geom.js",
  "renderer/js/icc.js",
  "renderer/js/icons.js",
  "renderer/js/icons-data.js",
  "renderer/js/importers.js",
  "renderer/js/io.js",
  "renderer/js/model.js",
  "renderer/js/paint.js",
  "renderer/js/panels2.js",
  "renderer/js/panels3.js",
  "renderer/js/pathfinder.js",
  "renderer/js/render.js",
  "renderer/js/state.js",
  "renderer/js/svg.js",
  "renderer/js/text.js",
  "renderer/js/tools.js",
  "renderer/js/ui.js",
  "renderer/js/v03.js",
  "renderer/js/v04.js",
  "renderer/js/v05.js",
  "renderer/js/v06.js",
  "renderer/js/v07.js",
  "renderer/js/v08.js",
  "renderer/js/v09.js",
  "renderer/js/v10.js",
  "renderer/js/v11.js",
  "renderer/js/v12.js",
  "renderer/js/v13.js",
  "renderer/js/v14.js",
  "renderer/js/v15.js",
  "renderer/js/v16.js",
  "renderer/js/v17.js",
  "renderer/js/v18.js",
  "renderer/js/v19.js",
  "renderer/js/v20.js",
  "renderer/js/v21.js",
  "renderer/js/v22.js",
  "renderer/js/v23.js",
  "renderer/js/v24.js",
  "renderer/js/v25.js",
  "renderer/js/v26.js",
  "renderer/js/v27.js",
  "renderer/js/v28.js",
  "renderer/js/v29.js",
  "vendor/imagetracer/imagetracer.js",
  "vendor/imagetracer/LICENSE",
  "vendor/opentype/LICENSE",
  "vendor/opentype/opentype.mjs",
  "vendor/paper/LICENSE",
  "vendor/paper/paper-core.min.js",
  "vendor/pdf-lib/LICENSE",
  "vendor/pdf-lib/pdf-lib.min.js",
  "web/bla-web.js",
  "web/icon-180.png",
  "web/icon-192.png",
  "web/icon-512.png",
  "web/touch.js",
  "web/web.css"
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CORE);
    await cache.addAll(PRECACHE.map((p) => new Request(p, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('bla-vector-core-') && name !== CORE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(LAZY).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  })().catch(async () => (await caches.match(req, { ignoreSearch: true })) || Response.error()));
});

// the page asks the waiting worker to take over (after the user clicks "Reload")
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});
