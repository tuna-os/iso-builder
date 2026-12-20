const test = require('node:test');
const assert = require('node:assert/strict');
const { buildShareParams, URL_PACKAGE_NAME } = require('../app/public/share-url.js');

const base = { experienceId: 'a', defaultExperienceId: 'a', image: '', platform: 'linux/amd64', defaultPlatform: 'linux/amd64', flatpaks: [], flatpaksEdited: false, packages: [], label: '', defaultLabel: 'TUNA' };
const q = (o) => buildShareParams({ ...base, ...o }).toString();

test('defaults produce an empty query', () => assert.equal(q({}), ''));
test('image plus non-default platform', () => assert.equal(q({ image: 'x:y', platform: 'linux/arm64' }), 'image=x%3Ay&platform=linux%2Farm64'));
test('platform ignored without image', () => assert.equal(q({ platform: 'linux/arm64' }), ''));
test('edited-but-empty flatpaks', () => assert.equal(q({ flatpaksEdited: true }), 'flatpaks='));
test('flatpaks and packages', () => assert.equal(q({ flatpaks: ['a.b', 'c.d'], packages: ['vim', 'git'] }), 'flatpaks=a.b%2Cc.d&packages=vim%2Cgit'));
test('non-default label; default label omitted', () => {
  assert.equal(q({ label: 'MINE' }), 'label=MINE');
  assert.equal(q({ label: 'TUNA' }), '');
});
test('non-default experience', () => assert.equal(q({ experienceId: 'b' }), 'experience=b'));
test('key order', () => {
  const keys = [...buildShareParams({ ...base, experienceId: 'b', image: 'i', platform: 'p', flatpaks: ['f'], packages: ['k'], label: 'L' }).keys()];
  assert.deepEqual(keys, ['experience', 'image', 'platform', 'flatpaks', 'packages', 'label']);
});
test('URL_PACKAGE_NAME', () => { assert.ok(URL_PACKAGE_NAME.test('g++')); assert.ok(!URL_PACKAGE_NAME.test('-x')); });
