var CACHE = 'farm-jobs-v1.8.0';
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

// Presentation is keyed to the current personal subscription, not to a job
// name or the previous worker. Use the same durable state as the app.
function readAlertBinding() {
  return new Promise(function (resolve) {
    if (!self.indexedDB) { resolve(null); return; }
    var open = self.indexedDB.open('farm-jobs', 1);
    open.onupgradeneeded = function () { open.transaction.abort(); };
    open.onerror = function () { resolve(null); };
    open.onsuccess = function () {
      var db = open.result;
      try {
        var tx = db.transaction('kv', 'readonly');
        var req = tx.objectStore('kv').get('alerts');
        req.onsuccess = function () { var v = req.result; resolve(v && !v.shared ? v.binding : null); };
        req.onerror = function () { resolve(null); };
        tx.oncomplete = tx.onabort = function () { db.close(); };
      } catch (_) { db.close(); resolve(null); }
    };
  });
}
function alertValid(data, binding) {
  return data && binding && /^[a-f0-9]{32}$/.test(data.install || '') && binding.install === data.install &&
    (data.kind === 'assignment' || data.kind === 'morning') && binding[data.kind] === true;
}
self.addEventListener('push', function (event) {
  var data;
  try { data = event.data && event.data.json(); } catch (_) { return; }
  event.waitUntil(readAlertBinding().then(function (binding) {
    if (!alertValid(data, binding) || !Number.isSafeInteger(data.count) || data.count < 1) return;
    var singular = data.count === 1;
    var body = data.kind === 'assignment' ? data.count + (singular ? ' new job' : ' new jobs') :
      data.count + (singular ? ' job due today' : ' jobs due today');
    return self.registration.showNotification('Farm Jobs', {
      body: body, icon: new URL('icons/icon-192.png', SHELL_URL).href,
      tag: 'farm-jobs-' + data.kind, data: { install: data.install, kind: data.kind, job: data.job || '' }
    });
  }));
});
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var data = event.notification.data;
  event.waitUntil(readAlertBinding().then(function (binding) {
    var fragment = '#/';
    if (alertValid(data, binding)) {
      if (data.kind === 'assignment' && /^[A-Za-z0-9_-]{1,80}$/.test(data.job)) fragment = '#/job/' + data.job;
      else if (data.kind === 'morning') fragment = '#/due-today';
    }
    var target = new URL(fragment, SHELL_URL).href;
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
      var client = clients.find(function (c) { return c.url.startsWith(SHELL_URL); });
      if (client && client.navigate) return client.navigate(target).then(function (same) { return same && same.focus(); });
      return self.clients.openWindow(target);
    });
  }));
});
