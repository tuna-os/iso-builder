const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../app/public/ddi.js');

test('ddiIsoLabel', () => {
  assert.equal(d.ddiIsoLabel('', 'fedora-42'), 'FEDORA_42');
  assert.equal(d.ddiIsoLabel('my live', 'x'), 'MY_LIVE');
  assert.equal(d.ddiIsoLabel('a.b-c_d', 'x'), 'A_B_C_D');
});
test('ddiIsoName', () => assert.equal(d.ddiIsoName('abc'), 'abc-live.iso'));
test('ddiFailureStage', () => {
  assert.match(d.ddiFailureStage(new Error('QuotaExceededError')), /ran out of storage/);
  assert.match(d.ddiFailureStage(new Error('Quota exceeded')), /ran out of storage/);
  const a = new Error('x'); a.name = 'AbortError';
  assert.match(d.ddiFailureStage(a), /Save cancelled/);
  assert.match(d.ddiFailureStage(new Error('download stalled')), /download stopped/);
  assert.equal(d.ddiFailureStage(new Error('boom')), 'Build failed.');
});
