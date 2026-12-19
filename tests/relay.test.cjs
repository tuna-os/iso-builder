const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_RELAY } = require('../app/public/image-ref.js');
const { resolveRelay, flathubSearchUrl, pkgSearchUrl, ddiBaseUrl } = require('../app/public/relay.js');

test('resolveRelay falls back to the default for empty/whitespace', () => {
  assert.equal(resolveRelay(''), DEFAULT_RELAY);
  assert.equal(resolveRelay('   \t'), DEFAULT_RELAY);
  assert.equal(resolveRelay(undefined), DEFAULT_RELAY);
});
test('resolveRelay trims and strips trailing slashes', () => {
  assert.equal(resolveRelay(' https://r.example/ '), 'https://r.example');
  assert.equal(resolveRelay('https://r.example///'), 'https://r.example');
  assert.equal(resolveRelay('https://r.example:8787'), 'https://r.example:8787');
});
test('url builders', () => {
  assert.equal(flathubSearchUrl('https://r'), 'https://r/flathub/search');
  assert.equal(ddiBaseUrl('https://r', 'fedora'), 'https://r/ddi/fedora');
  assert.equal(pkgSearchUrl('https://r', 'vim', 'fedora'), 'https://r/pkgsearch?q=vim&family=fedora');
  assert.equal(pkgSearchUrl('https://r', 'a b&c é', 'arch'),
    'https://r/pkgsearch?q=a%20b%26c%20%C3%A9&family=arch');
});
