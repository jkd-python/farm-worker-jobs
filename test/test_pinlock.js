const test = require('node:test');
const assert = require('node:assert/strict');
const PinLock = require('../apps-script/PinLock.js');

test('wrong PINs grow the delay to 15 minutes and do not block another worker', () => {
  const start = Date.UTC(2026, 11, 1, 18, 0, 0);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map(function (fails) { return PinLock.delayMs(fails) / 60000; }),
    [1, 2, 4, 8, 15, 15]
  );
  let state = {};
  let now = start;
  [1, 2, 4, 8, 15].forEach(function (minutes) {
    state = PinLock.fail(state, 'w_a', now);
    assert.equal(state.w_a.lockedUntil - now, minutes * 60000);
    assert.equal(PinLock.check(state, 'w_b', now).ok, true);
    const blocked = PinLock.check(state, 'w_a', now + 1000);
    assert.equal(blocked.ok, false);
    assert.match(blocked.error, /Try again in/);
    now = state.w_a.lockedUntil;
  });
  state = PinLock.clear(state, 'w_a');
  assert.equal(PinLock.check(state, 'w_a', now).ok, true);
});

test('a PIN that is not 6 digits is rejected', () => {
  assert.equal(PinLock.validPin('123456'), true);
  assert.equal(PinLock.validPin('1234'), false);
  assert.equal(PinLock.validPin('1234567'), false);
  assert.equal(PinLock.validPin('12a456'), false);
});