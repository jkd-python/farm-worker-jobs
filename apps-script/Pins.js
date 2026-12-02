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
    var numeric = false;
    if (text.indexOf('n:') === 0) {
      numeric = true;
      text = text.slice(2);
    }
    var cut = text.indexOf(':');
    if (cut <= 0) return null;
    return { numeric: numeric, salt: text.slice(0, cut), hash: text.slice(cut + 1) };
  }

  function stripZeros(pin) {
    var text = plain(pin).replace(/^0+/, '');
    return text || '0';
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

  function check(pin, stored, digestFn) {
    var parts = split(stored);
    if (!parts || !parts.hash) return { ok: false, upgrade: false };
    var typed = plain(pin);
    var candidates = [typed];
    if (parts.numeric) {
      var stripped = stripZeros(typed);
      if (stripped !== typed) candidates.push(stripped);
    }
    for (var i = 0; i < candidates.length; i++) {
      if (same(digestFn(parts.salt + ':' + candidates[i]), parts.hash)) {
        return { ok: true, upgrade: parts.numeric };
      }
    }
    return { ok: false, upgrade: false };
  }

  function verify(pin, stored, digestFn) {
    return check(pin, stored, digestFn).ok;
  }

  // Hash a plain PIN once. A numeric Sheet cell lost its leading zeros, so
  // those hashes are marked n:salt:hash. A row that already has PinHash is left unchanged.
  function migrateRow(row, saltFn, digestFn) {
    var existing = String(row.PinHash || '');
    if (existing) return { pinHash: existing, hashed: false };
    var pin = plain(row.PIN);
    if (!pin) return { pinHash: '', hashed: false };
    var stored = hash(pin, saltFn(), digestFn);
    if (typeof row.PIN === 'number') stored = 'n:' + stored;
    return { pinHash: stored, hashed: true };
  }

  return { plain: plain, hash: hash, verify: verify, check: check, migrateRow: migrateRow };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Pins;
}
