var CACHE = 'farm-jobs-v1.6.3';
var RELEASE = CACHE.slice('farm-jobs-v'.length);
var VERSIONED = ['app.js', 'today.js', 'styles.css', 'config.js', 'version.js'];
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
        var store = tx.objectStore('kv');
        var req = store.get('alerts'), signedIn = store.get('session');
        tx.oncomplete = function () {
          var v = req.result, session = signedIn.result;
          var usable = v && !v.shared && v.binding && session && session.worker &&
            session.worker.id === v.binding.worker && (!v.binding.evening || session.worker.role === 'admin');
          resolve(usable ? v.binding : null);
          db.close();
        };
        tx.onabort = tx.onerror = function () { resolve(null); db.close(); };
      } catch (_) { db.close(); resolve(null); }
    };
  });
}
function alertValid(data, binding) {
  return data && binding && /^[a-f0-9]{32}$/.test(data.install || '') && binding.install === data.install &&
    (data.kind === 'assignment' || data.kind === 'morning' || data.kind === 'evening') && binding[data.kind] === true;
}
self.addEventListener('push', function (event) {
  var data;
  try { data = event.data && event.data.json(); } catch (_) { return; }
  event.waitUntil(readAlertBinding().then(function (binding) {
    if (!alertValid(data, binding) || !Number.isSafeInteger(data.count) || data.count < 1) return;
    var singular = data.count === 1;
    var body = data.kind === 'assignment' ? data.count + (singular ? ' new job' : ' new jobs') :
      data.count + (singular ? ' job due today' : ' jobs due today');
    if (data.kind === 'evening') {
      if (![data.completed, data.attention, data.cleared].every(function (n) { return Number.isSafeInteger(n) && n >= 0; })) return;
      var nums = [];
      if (data.completed) nums.push(data.completed + ' completed');
      if (data.attention) nums.push(data.attention === 1 ? '1 needs attention' : data.attention + ' need attention');
      if (!nums.length && data.cleared) nums.push(data.cleared === 1 ? '1 block cleared' : data.cleared + ' blocks cleared');
      if (!nums.length) return;
      body = nums.join(', ');
    }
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
      else if (data.kind === 'evening') fragment = '#/admin/digest';
    }
    var target = new URL(fragment, SHELL_URL).href;
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
      var client = clients.find(function (c) { return c.url.startsWith(SHELL_URL); });
      if (client && client.navigate) return client.navigate(target).then(function (same) { return same && same.focus(); });
      return self.clients.openWindow(target);
    });
  }));
});
