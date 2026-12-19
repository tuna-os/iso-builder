'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MIN_FREE_GB, assessStorageQuota } = require('../app/public/iso-output.js');

test('MIN_FREE_GB is 9.5', () => assert.equal(MIN_FREE_GB, 9.5));

test('non-finite quota or usage is unknown', () => {
  for (const [q, u] of [[NaN, 0], [Infinity, 0], [1e10, NaN], [1e10, Infinity], [undefined, 1]]) {
    assert.deepEqual(assessStorageQuota(q, u), { freeGB: null, level: 'unknown' });
  }
});

test('exactly 9.5 GB free is ok', () => {
  assert.deepEqual(assessStorageQuota(9.5e9, 0), { freeGB: 9.5, level: 'ok' });
});

test('just under 9.5 GB free warns', () => {
  assert.equal(assessStorageQuota(9.5e9 - 1e6, 0).level, 'warn');
});

test('exactly 4.0 GB free warns, just under blocks', () => {
  assert.equal(assessStorageQuota(4e9, 0).level, 'warn');
  const r = assessStorageQuota(4e9 - 1e6, 0);
  assert.equal(r.level, 'blocked');
  assert.ok(r.freeGB < 4.0);
});

test('plenty free is ok', () => {
  assert.deepEqual(assessStorageQuota(100e9, 40e9), { freeGB: 60, level: 'ok' });
});
