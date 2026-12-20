const test = require('node:test');
const assert = require('node:assert/strict');
const ref = require('../app/public/image-ref.js');
globalThis.sameImageRef = ref.sameImageRef;
const o = require('../app/public/operation-state.js');

test('deepFreeze freezes nested objects and tolerates primitives', () => {
  const x = o.deepFreeze({ a: { b: [1, { c: 2 }] } });
  assert.ok(Object.isFrozen(x.a.b[1]));
  assert.equal(o.deepFreeze(null), null);
  assert.equal(o.deepFreeze(3), 3);
});
test('normalizeVolumeLabel uppercases, replaces and falls back', () => {
  assert.equal(o.normalizeVolumeLabel('my iso-1', 'TUNA'), 'MY_ISO_1');
  assert.equal(o.normalizeVolumeLabel('', 'TUNA'), 'TUNA');
  assert.equal(o.normalizeVolumeLabel(undefined, 'TUNA'), 'TUNA');
});
test('customOutputFilename uses last path segment', () => {
  assert.equal(o.customOutputFilename('tuna', 'ghcr.io/a/b:latest'), 'tuna-b-latest.iso');
  assert.equal(o.customOutputFilename('tuna', ''), 'tuna-image.iso');
  assert.equal(o.customOutputFilename('tuna', 'x/'), 'tuna-image.iso');
});
test('requestChanged compares structurally', () => {
  assert.equal(o.requestChanged({ a: 1 }, { a: 1 }), false);
  assert.equal(o.requestChanged({ a: 1 }, { a: 2 }), true);
});
test('operationMatchesState checks image, registry and platform', () => {
  const op = { request: { image: 'a/b', registry: 'r', target: { platform: 'x86_64' } }, platform: 'x86_64' };
  const s = { registry: 'r', image: 'a/b', wantPlat: 'x86_64' };
  assert.equal(o.operationMatchesState(op, s), true);
  assert.equal(o.operationMatchesState(op, { ...s, registry: 'q' }), false);
  assert.equal(o.operationMatchesState(op, { ...s, image: 'c/d' }), false);
  assert.equal(o.operationMatchesState(op, { ...s, wantPlat: 'arm64' }), false);
  assert.equal(o.operationMatchesState(null, s), false);
  assert.equal(o.operationMatchesState({}, s), false);
});
