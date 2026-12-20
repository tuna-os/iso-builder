const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../app/public/wasm-engine.js');

test('thresholds', () => {
  assert.equal(w.WASM32_LIMIT_MB, 4096);
  assert.equal(w.WASM_WARN_MB, 3400);
  assert.equal(w.WASM_WEDGED_MB, 3900);
  assert.equal(w.WEDGE_AFTER_MS, 120_000);
  assert.equal(w.JSHEAP_WARN_MB, 1024);
});

test('ignores unreadable readings', () => {
  for (const bad of [-1, NaN, 0, Infinity * 0]) {
    assert.deepEqual(w.assessEngineMemory(bad, bad, 1e9), { wasmWarn: false, wedged: false, jsWarn: false });
  }
});

test('below warning', () => {
  assert.deepEqual(w.assessEngineMemory(w.WASM_WARN_MB - 1, w.JSHEAP_WARN_MB - 1, 1e9), { wasmWarn: false, wedged: false, jsWarn: false });
});

test('warns at WASM_WARN_MB once', () => {
  assert.equal(w.assessEngineMemory(w.WASM_WARN_MB, -1, 0).wasmWarn, true);
  assert.equal(w.assessEngineMemory(w.WASM_WARN_MB, -1, 0, { warned: true }).wasmWarn, false);
});

test('wedged only after WEDGE_AFTER_MS at WASM_WEDGED_MB', () => {
  assert.equal(w.assessEngineMemory(w.WASM_WEDGED_MB, -1, w.WEDGE_AFTER_MS).wedged, false);
  assert.equal(w.assessEngineMemory(w.WASM_WEDGED_MB, -1, w.WEDGE_AFTER_MS + 1).wedged, true);
  assert.equal(w.assessEngineMemory(w.WASM_WEDGED_MB - 1, -1, 1e9).wedged, false);
});

test('js heap warning at JSHEAP_WARN_MB once', () => {
  assert.equal(w.assessEngineMemory(-1, w.JSHEAP_WARN_MB, 0).jsWarn, true);
  assert.equal(w.assessEngineMemory(-1, w.JSHEAP_WARN_MB, 0, { jsWarned: true }).jsWarn, false);
});
