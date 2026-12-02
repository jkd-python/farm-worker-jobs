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
  const numeric = Pins.migrateRow({ PIN: 654321, PinHash: '' }, function () { return 's'; }, digest);
  assert.equal(Pins.verify('654321', numeric.pinHash, digest), true);
});