// PIN storage is salt:sha256. The digest function is injected so tests can
// use Node's SHA-256 and Apps Script can use Utilities.computeDigest.

var Pins = (function () {
  function plain(value) {
    if (value == null || value === '') return '';
    if (typeof value === 'number' && isFinite(value)) return String(Math.trunc(value));
    return String(value).replace(/\s+/g, '');
  }

  function split(stored) {
    var text = String(stored || '');
    var cut = text.indexOf(':');
    if (cut <= 0) return null;
    return { salt: text.slice(0, cut), hash: text.slice(cut + 1) };
  }

  function same(a, b) {
    if (a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  function hash(pin, salt, digestFn) {
    return salt + ':' + digestFn(salt + ':' + pin);
  }

  function verify(pin, stored, digestFn) {
    var parts = split(stored);
    if (!parts || !parts.hash) return false;
    return same(digestFn(parts.salt + ':' + plain(pin)), parts.hash);
  }

  // Hash a plain PIN once. A row that already has PinHash is left unchanged.
  function migrateRow(row, saltFn, digestFn) {
    var existing = String(row.PinHash || '');
    if (existing) return { pinHash: existing, hashed: false };
    var pin = plain(row.PIN);
    if (!pin) return { pinHash: '', hashed: false };
    return { pinHash: hash(pin, saltFn(), digestFn), hashed: true };
  }

  return { plain: plain, hash: hash, verify: verify, migrateRow: migrateRow };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Pins;
}
