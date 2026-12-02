const test = require('node:test');
const assert = require('node:assert/strict');
const PinLock = require('../apps-script/PinLock.js');

test('five failures lock that worker and that PIN for 15 minutes', () => {
  const start = Date.UTC(2026, 11, 1, 18, 0, 0);
  let state = PinLock.fresh();
  for (let i = 0; i < PinLock.MAX_FAILS; i++) state = PinLock.fail(state, start + i, '1357', 'w_sam');
  const blocked = PinLock.check(state, start + 1000, '1357', 'w_sam');
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /15 minutes/);
  const later = PinLock.check(state, start + PinLock.LOCK_MS + 2000, '1357', 'w_sam');
  assert.equal(later.ok, true);
});

test('a global burst throttles even a different PIN', () => {
  const start = Date.UTC(2026, 11, 1, 18, 0, 0);
  let state = PinLock.fresh();
  for (let i = 0; i < PinLock.GLOBAL_MAX; i++) state = PinLock.fail(state, start + i, '000' + i, '');
  const blocked = PinLock.check(state, start + 1000, '2468', 'w_jon');
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Too many sign-in attempts/);
});
