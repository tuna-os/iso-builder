const test = require('node:test');
const assert = require('node:assert/strict');
const ps = require('../app/public/package-search.js');

test('fpMetadata keeps only flathub https icons and typed fields', () => {
  assert.deepEqual(ps.fpMetadata({ name: 'A', summary: 'S', icon: 'https://dl.flathub.org/x.png', arches: ['x86_64', 3] }),
    { name: 'A', summary: 'S', icon: 'https://dl.flathub.org/x.png', arches: ['x86_64'] });
  for (const icon of ['http://dl.flathub.org/x.png', 'https://evil.example/x.png', 'https://u:p@flathub.org/x.png', 'nope', undefined])
    assert.equal(ps.fpMetadata({ icon }).icon, '');
  assert.deepEqual(ps.fpMetadata(), { name: '', summary: '', icon: '', arches: null });
  assert.equal(ps.fpMetadata({ name: 5, summary: {} }).name, '');
});

test('fpCollect and pkgCollect return only checked ids in insertion order', () => {
  ps.fpItems.clear(); ps.pkgItems.clear();
  ps.fpItems.set('a.b', { checked: true }); ps.fpItems.set('c.d', { checked: false }); ps.fpItems.set('e.f', { checked: true });
  assert.deepEqual(ps.fpCollect(), ['a.b', 'e.f']);
  ps.pkgItems.set('vim', { checked: true }); ps.pkgItems.set('git', { checked: false });
  assert.deepEqual(ps.pkgCollect(), ['vim']);
});
