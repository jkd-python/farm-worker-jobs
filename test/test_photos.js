const test = require('node:test');
const assert = require('node:assert/strict');
const Photos = require('../apps-script/Photos.js');

test('image bytes map to a mime type and extension, and other files are rejected', () => {
  assert.deepEqual(Photos.imageKind([0xff, 0xd8, 0xff, 0xe0]), { mime: 'image/jpeg', ext: 'jpg' });
  assert.deepEqual(Photos.imageKind([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]), { mime: 'image/png', ext: 'png' });
  assert.deepEqual(Photos.imageKind([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), { mime: 'image/gif', ext: 'gif' });
  const webp = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
  assert.deepEqual(Photos.imageKind(webp), { mime: 'image/webp', ext: 'webp' });
  assert.equal(Photos.imageKind([0x25, 0x50, 0x44, 0x46]), null);
  assert.equal(Photos.imageKind([0x3c, 0x68, 0x74, 0x6d, 0x6c]), null);
});
