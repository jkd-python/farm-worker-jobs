// Image sniffing for completion photos. Rejects anything that is not a
// JPEG, PNG, GIF, or WEBP, and names the file with that type's extension.

var Photos = (function () {
  function byte(bytes, index) {
    var value = bytes[index];
    return value == null ? -1 : value & 255;
  }

  function imageKind(bytes) {
    if (!bytes || bytes.length < 3) return null;
    if (byte(bytes, 0) === 0xff && byte(bytes, 1) === 0xd8 && byte(bytes, 2) === 0xff) {
      return { mime: 'image/jpeg', ext: 'jpg' };
    }
    if (byte(bytes, 0) === 0x89 && byte(bytes, 1) === 0x50 && byte(bytes, 2) === 0x4e && byte(bytes, 3) === 0x47) {
      return { mime: 'image/png', ext: 'png' };
    }
    if (byte(bytes, 0) === 0x47 && byte(bytes, 1) === 0x49 && byte(bytes, 2) === 0x46 && byte(bytes, 3) === 0x38) {
      return { mime: 'image/gif', ext: 'gif' };
    }
    if (byte(bytes, 0) === 0x52 && byte(bytes, 1) === 0x49 && byte(bytes, 2) === 0x46 && byte(bytes, 3) === 0x46 &&
        byte(bytes, 8) === 0x57 && byte(bytes, 9) === 0x45 && byte(bytes, 10) === 0x42 && byte(bytes, 11) === 0x50) {
      return { mime: 'image/webp', ext: 'webp' };
    }
    return null;
  }

  return { imageKind: imageKind };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Photos;
}
