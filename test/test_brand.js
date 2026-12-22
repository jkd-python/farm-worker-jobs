const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'docs/styles.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'docs/manifest.json'), 'utf8'));
const sw = fs.readFileSync(path.join(root, 'docs/sw.js'), 'utf8');

function channel(hex, index) {
  const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function contrast(foreground, background) {
  function lum(hex) {
    return 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
  }
  const lighter = Math.max(lum(foreground), lum(background));
  const darker = Math.min(lum(foreground), lum(background));
  return (lighter + 0.05) / (darker + 0.05);
}

test('brand text pairs meet WCAG AA and gold is not text on white', () => {
  const allowed = ['#030303', '#000000', '#FFFFFF', '#0B391D', '#1B5E20', '#2F6B2B', '#FBC604'];
  const used = css.match(/#[0-9A-Fa-f]{6}/g).map(function (hex) { return hex.toUpperCase(); });
  used.forEach(function (hex) {
    assert.ok(allowed.indexOf(hex) !== -1 || ['#9F2222', '#B42318'].includes(hex), hex + ' is not an approved color');
  });

  const pairs = [];
  css.split('\n').forEach(function (line) {
    const match = line.match(/(#[0-9A-Fa-f]{6})\s+on\s+(#[0-9A-Fa-f]{6})/i);
    if (match) pairs.push([match[1].toUpperCase(), match[2].toUpperCase()]);
  });
  const danger = css.match(/\nbutton\.danger\s*\{([^}]+)\}/)[1];
  assert.match(danger, /color:\s*#FFFFFF/);
  assert.match(danger, /background:\s*#9F2222/);
  pairs.push(['#FFFFFF', '#9F2222'], ['#B42318', '#FFFFFF']);
  assert.ok(pairs.length >= 4);
  pairs.forEach(function (pair) {
    const ratio = contrast(pair[0], pair[1]);
    assert.ok(ratio >= 4.5, pair.join(' on ') + ' is ' + ratio.toFixed(2) + ':1');
  });

  assert.equal(pairs.some(function (pair) { return pair[0] === '#FBC604' && pair[1] === '#FFFFFF'; }), false);
  css.split('\n').forEach(function (line) {
    const trimmed = line.trim();
    if (/^color\s*:/.test(trimmed)) {
      assert.equal(/#FBC604|var\(--accent\)/i.test(trimmed), false, trimmed);
    }
  });
});

test('tap targets are at least 48px and the header logo is 52px with clear space', () => {
  assert.match(css, /button\.primary,\s*button\.secondary,\s*button\.danger,\s*nav a,\s*nav button,\s*\.text-button,\s*\.card,\s*\.check,\s*input,\s*select,\s*textarea\s*\{[^}]*min-height:\s*48px/);
  assert.match(css, /\.logo\s*\{[^}]*height:\s*52px/);
  const header = css.match(/\.header-inner\s*\{([^}]+)\}/)[1];
  const padding = header.match(/padding:\s*(\d+)px/)[1];
  assert.ok(Number(padding) >= 52 * 0.08);
  const logo = css.match(/\.logo\s*\{([^}]+)\}/)[1];
  const margin = logo.match(/margin:\s*0\s+0\s+(\d+)px/)[1];
  assert.ok(Number(margin) >= 52 * 0.08);
});

test('manifest, theme color, and precached icons are the Dickson Farm set', () => {
  assert.equal(manifest.theme_color, '#0B391D');
  assert.equal(manifest.background_color, '#FFFFFF');
  assert.match(html, /name="theme-color"\s+content="#0B391D"/);
  assert.match(html, /fonts\.googleapis\.com\/css2\?family=Barlow:wght@400;500;600;700&family=Barlow\+Condensed:wght@600;700&display=swap/);
  assert.match(html, /href="icons\/apple-touch-icon\.png"/);
  const icons = {};
  manifest.icons.forEach(function (icon) { icons[icon.purpose + ' ' + icon.sizes] = icon.src; });
  assert.equal(icons['any 192x192'], 'icons/icon-192.png');
  assert.equal(icons['any 512x512'], 'icons/icon-512.png');
  assert.equal(icons['maskable 512x512'], 'icons/icon-maskable-512.png');
  assert.match(sw, /farm-jobs-v\d+/);
  assert.match(css, /\.header-inner\s*\{[^}]*max-width:\s*40rem/);
  assert.match(css, /label\.tap\s*\{[^}]*color:\s*var\(--ink\)/);
  assert.match(css, /width:\s*100vw/);
  assert.match(css, /img\.preview\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(css, /font-size:\s*1\.0625rem/);
  ['./logo.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png'].forEach(function (file) {
    assert.ok(sw.indexOf(file) !== -1, file);
    assert.ok(fs.existsSync(path.join(root, 'docs', file)));
  });
});

test('due today uses the accent edge', () => {
  assert.match(css, /\.card\.today\s*\{\s*border-left-color: var\(--accent\)/);
});
