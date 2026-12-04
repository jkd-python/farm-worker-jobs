var CACHE = 'farm-jobs-v1.6.2';
var RELEASE = CACHE.slice('farm-jobs-v'.length);
var VERSIONED = ['app.js', 'today.js', 'overview.js', 'styles.css', 'config.js', 'version.js'];
var SHELL_URL = self.registration.scope;
var FILES = [
  SHELL_URL,
  './manifest.json',
  './logo.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
].concat(VERSIONED.map(function (file) { return './' + file + '?v=' + RELEASE; }));

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(FILES.map(function (url) { return new Request(url, { cache: 'reload', redirect: 'error' }); })).then(function () {
        return cache.match(SHELL_URL);
      }).then(function (response) {
        if (!response || response.redirected) throw new Error('Farm Jobs needs a direct cached shell');
        return response.text();
      }).then(function (html) {
        var marker = html.match(/<meta name="farm-jobs-release" content="([0-9.]+)">/);
        if (!marker || marker[1] !== RELEASE) throw new Error('Farm Jobs release files are not in sync yet');
      });
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (key) {
        return key.indexOf('farm-jobs-v') === 0 && key !== CACHE;
      }).map(function (key) {
        return caches.delete(key);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  var indexUrl = new URL('./index.html', self.registration.scope);
  var appPath = new URL(SHELL_URL).pathname;
  var shellPath = url.pathname === appPath || url.pathname === indexUrl.pathname;
  // Keep both the current and previous release-check URLs network-only.
  if (shellPath && url.searchParams.get('release-check') === '1') return;

  // Keep the labeled HTML and script snapshot from the same installation.
  // A worker update replaces the complete set instead of mixing versions.
  var shell = request.mode === 'navigate' && shellPath;
  event.respondWith(
    caches.open(CACHE).then(function (cache) {
      return cache.match(shell ? SHELL_URL : request).then(function (cached) {
        return cached && (!shell || !cached.redirected) ? cached : fetch(request);
      });
    })
  );
});
