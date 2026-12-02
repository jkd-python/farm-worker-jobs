// Failed PIN attempts. Five failures lock that PIN and, when the PIN belongs
// to a worker, that worker id for 15 minutes. A global cap throttles guessing.

var PinLock = (function () {
  var MAX_FAILS = 5;
  var LOCK_MS = 15 * 60 * 1000;
  var GLOBAL_MAX = 20;
  var GLOBAL_WINDOW_MS = 15 * 60 * 1000;
  var LOCKED = 'Too many tries for that PIN. Try again in 15 minutes.';
  var THROTTLED = 'Too many sign-in attempts. Try again later.';

  function fresh() {
    return { globalFails: [], workers: {}, pins: {} };
  }

  function prune(state, now) {
    var copy = state || fresh();
    copy.globalFails = (copy.globalFails || []).filter(function (stamp) {
      return now - stamp < GLOBAL_WINDOW_MS;
    });
    copy.workers = copy.workers || {};
    copy.pins = copy.pins || {};
    return copy;
  }

  function locked(row, now) {
    return !!(row && row.lockedUntil > now);
  }

  function check(state, now, pin, workerId) {
    var current = prune(state, now);
    if (current.globalFails.length >= GLOBAL_MAX) return { ok: false, error: THROTTLED };
    if (pin && locked(current.pins[pin], now)) return { ok: false, error: LOCKED };
    if (workerId && locked(current.workers[workerId], now)) return { ok: false, error: LOCKED };
    return { ok: true };
  }

  function bump(row, now) {
    var next = { fails: (row && row.fails) || 0, lockedUntil: (row && row.lockedUntil) || 0 };
    if (next.lockedUntil > now) return next;
    next.fails += 1;
    if (next.fails >= MAX_FAILS) {
      next.lockedUntil = now + LOCK_MS;
      next.fails = 0;
    }
    return next;
  }

  function fail(state, now, pin, workerId) {
    var current = prune(state, now);
    current.globalFails.push(now);
    if (pin) current.pins[pin] = bump(current.pins[pin], now);
    if (workerId) current.workers[workerId] = bump(current.workers[workerId], now);
    return current;
  }

  function succeed(state, workerId) {
    var current = state || fresh();
    if (workerId && current.workers) delete current.workers[workerId];
    return current;
  }

  return {
    fresh: fresh,
    check: check,
    fail: fail,
    succeed: succeed,
    MAX_FAILS: MAX_FAILS,
    LOCK_MS: LOCK_MS,
    GLOBAL_MAX: GLOBAL_MAX
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PinLock;
}
