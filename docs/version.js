(function () {
  var selector = 'meta[name="farm-jobs-release"]';
  var activeMeta = document.querySelector(selector);
  var status = document.getElementById('release-update');
  if (!activeMeta || !status || typeof fetch !== 'function') return;
  var active = parseVersion(activeMeta.content);
  if (!active) return;
  var releaseUrl = new URL('index.html', document.baseURI);
  releaseUrl.searchParams.set('release-check', '1');
  var checking = false;

  function parseVersion(value) {
    if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value || '')) return null;
    return value.split('.').map(Number);
  }

  function newer(candidate) {
    for (var i = 0; i < active.length; i++) {
      if (candidate[i] !== active[i]) return candidate[i] > active[i];
    }
    return false;
  }

  function checkRelease() {
    if (checking || !navigator.onLine) return;
    checking = true;
    fetch(releaseUrl.href, { cache: 'no-store' }).then(function (response) {
      if (!response.ok) throw new Error('Release check failed');
      return response.text();
    }).then(function (html) {
      if (!navigator.onLine) return;
      var marker = new DOMParser().parseFromString(html, 'text/html').querySelector(selector);
      var candidate = marker && parseVersion(marker.content);
      var available = candidate && newer(candidate);
      status.textContent = available ? ' · Update available (v' + candidate.join('.') + '). Reopen Farm Jobs when you’re done.' : '';
      status.hidden = !available;
      if (available && navigator.serviceWorker) {
        navigator.serviceWorker.getRegistration().then(function (registration) {
          if (registration) return registration.update();
        }).catch(function () {});
      }
    }).catch(function () {}).finally(function () {
      checking = false;
    });
  }

  window.addEventListener('online', checkRelease);
  window.addEventListener('offline', function () { status.hidden = true; });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') checkRelease();
  });
  checkRelease();
})();
