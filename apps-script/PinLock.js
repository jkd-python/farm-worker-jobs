// Per-worker sign-in delay. Wrong PINs wait 1, 2, 4, 8, then 15 minutes.
// Another worker is a different key. A correct PIN clears the counter.

var PinLock = (function () {
  var CAP_MS = 15 * 60 * 1000;

  function delayMs(fails) {
    if (fails <= 0) return 0;
    var minutes = Math.pow(2, fails - 1);
    if (minutes > 15) minutes = 15;
    return minutes * 60 * 1000;
  }

  function row_(state, workerId) {
    var current = state || {};
    return current[workerId] || { fails: 0, lockedUntil: 0 };
  }

  function waitMessage(ms) {
    var seconds = Math.ceil(ms / 1000);
    if (seconds >= 60) {
      var minutes = Math.ceil(seconds / 60);
      return 'Try again in ' + minutes + ' minute' + (minutes === 1 ? '' : 's') + '.';
    }
    return 'Try again in ' + seconds + ' second' + (seconds === 1 ? '' : 's') + '.';
  }

  function check(state, workerId, now) {
    var row = row_(state, workerId);
    if (!row.lockedUntil || row.lockedUntil <= now) return { ok: true };
    return { ok: false, error: waitMessage(row.lockedUntil - now), retryAt: row.lockedUntil };
  }

  function fail(state, workerId, now) {
    var current = state || {};
    var row = row_(current, workerId);
    if (row.lockedUntil > now) return current;
    row.fails += 1;
    row.lockedUntil = now + delayMs(row.fails);
    current[workerId] = row;
    return current;
  }

  function clear(state, workerId) {
    var current = state || {};
    if (workerId) delete current[workerId];
    return current;
  }

  function validPin(pin) {
    return /^\d{6}$/.test(String(pin || ''));
  }

  return {
    delayMs: delayMs,
    check: check,
    fail: fail,
    succeed: clear,
    clear: clear,
    validPin: validPin,
    CAP_MS: CAP_MS
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PinLock;
}
