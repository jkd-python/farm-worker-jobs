const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Pins = require('../apps-script/Pins.js');

function digest(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

test('a PIN is stored as salt:sha256 and a second migration does not rehash it', () => {
  let salts = 0;
  const first = Pins.migrateRow({ PIN: '123456', PinHash: '' }, function () {
    salts += 1;
    return 'salt1';
  }, digest);
  assert.equal(first.hashed, true);
  assert.equal(first.pinHash, 'salt1:' + digest('salt1:123456'));
  assert.equal(Pins.verify('123456', first.pinHash, digest), true);
  assert.equal(Pins.verify('654321', first.pinHash, digest), false);
  const second = Pins.migrateRow({ PIN: '123456', PinHash: first.pinHash }, function () {
    return 'other';
  }, digest);
  assert.equal(second.hashed, false);
  assert.equal(second.pinHash, first.pinHash);
  const numeric = Pins.migrateRow({ PIN: 66283, PinHash: '' }, function () { return 's'; }, digest);
  assert.equal(numeric.pinHash.indexOf('n:'), 0);
  assert.equal(Pins.verify('66283', numeric.pinHash, digest), true);
  var typed = Pins.check('066283', numeric.pinHash, digest);
  assert.equal(typed.ok, true);
  assert.equal(typed.upgrade, true);
  assert.equal(Pins.verify('166283', numeric.pinHash, digest), false);
  const text = Pins.migrateRow({ PIN: '066283', PinHash: '' }, function () { return 't'; }, digest);
  assert.equal(text.pinHash.indexOf('n:'), -1);
  assert.equal(Pins.verify('66283', text.pinHash, digest), false);
  const upgraded = Pins.hash('066283', 'newsalt', digest);
  assert.equal(Pins.check('066283', upgraded, digest).upgrade, false);
  assert.equal(Pins.verify('66283', upgraded, digest), false);
  const kept = Pins.migrateRow({ PIN: 66283, PinHash: numeric.pinHash }, function () { return 'other'; }, digest);
  assert.equal(kept.hashed, false);
  assert.equal(kept.pinHash, numeric.pinHash);
});