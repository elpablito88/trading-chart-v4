/* Service worker: прекэш оболочки, cache-first для своих файлов.
   VERSION при сборке dist/ заменяется меткой сборки (scripts/build-dist.mjs),
   поэтому каждый выкат ставит новый воркер и чистит старый кэш. */
const VERSION = 'finam-chart-v4-202612084';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'trade.css',
  'src/trade.js',
  'src/trade-form.js',
  'src/chart-settings.js',
  'manifest.webmanifest',
  'src/app.js',
  'src/chart.js',
  'src/series.js',
  'src/icons.js',
  'src/icons-ds.js',
  'src/carousel.js',
  'src/adv-sheet.js',
  'src/adv-form.js',
  'src/alert-form.js',
  'src/style-sheet.js',
  'src/menu.js',
  'src/slider-input.js',
  'src/screen-corner.js',
  'src/about.js',
  'src/haptics.js',
  'src/icons-price.js',
  'src/data.js',
  'src/indicators.js',
  'src/pane-indicators.js',
  'src/sub-chart.js',
  'src/indicators-ui.js',
  'src/catalog.js',
  'src/tokens.js',
  'src/fs-bar.js',
  'src/accounts.js',
  'src/keypad.js',
  'src/term-picker.js',
  'assets/fonts/Inter-roman.var.woff2',
  'assets/header-glow.png',
  'assets/icon-192.png',
  'assets/apple-touch-icon.png',
  'assets/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!sameOrigin && !isFont) return;

  const put = (res) => {
    if (res && res.status === 200) {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  };

  // Навигации и оболочку берём из сети, чтобы обновление долетало сразу.
  // cache: 'no-cache' — мимо HTTP-кэша: хостинг отдаёт файлы с max-age=3600,
  // и без этого iOS ещё час показывала старые стили после выката.
  const isShell = req.mode === 'navigate' || /\.(html|js|css|webmanifest)$/.test(url.pathname);
  if (sameOrigin && isShell) {
    const fresh = req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache' }) : fetch(req, { cache: 'no-cache' });
    e.respondWith(fresh.then(put).catch(() => caches.match(req).then((hit) => hit || caches.match('index.html'))));
    return;
  }

  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then(put).catch(() => caches.match('index.html'))),
  );
});
