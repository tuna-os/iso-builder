const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '../app/public/app.js'), 'utf8');
const operationStateSource = fs.readFileSync(path.join(__dirname, '../app/public/operation-state.js'), 'utf8');
const isoOutputSource = fs.readFileSync(path.join(__dirname, '../app/public/iso-output.js'), 'utf8');
const quickSource = fs.readFileSync(path.join(__dirname, '../app/public/quick-start.js'), 'utf8');
const writeMedium = require('../app/public/write-medium.js');
const legacySource = fs.readFileSync(path.join(__dirname, '../app/public/legacy-fallback.js'), 'utf8');
const builderConfig = require('../app/public/builder-config.js').validate(
  structuredClone(require('../app/public/builder-config.json')),
);

const D = (c) => `sha256:${c.repeat(64)}`;
const PIN = {
  ref: 'ghcr.io/tuna-os/flounder-installer:stable',
  manifestDigest: D('a'),
  sha256: D('b'),
  sizeBytes: 2_000_000_000,
  receiptDigest: D('c'),
  cosignIdentity: 'https://github.com/tuna-os/tunaOS/.github/workflows/ci.yml@refs/heads/main',
};

function appSlice(name, next) {
  const start = appSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  const end = appSource.indexOf(next, start);
  assert.ok(start >= 0 && end > start, `missing app.js function ${name}`);
  return appSource.slice(start, end);
}

function makeElement(id) {
  const children = [];
  return {
    id,
    value: '',
    textContent: '',
    disabled: false,
    hidden: false,
    href: '',
    dataset: {},
    children,
    classList: {
      _set: new Set(['hidden']),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, on) { if (on === undefined) { if (this._set.has(c)) this._set.delete(c); else this._set.add(c); } else if (on) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    append(...nodes) { children.push(...nodes); },
    replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
    before() {},
    after() {},
    scrollIntoView() {},
    click() {},
  };
}

function createAppHarness({ qualStatus = 'qualified', freeGB = 20, withPin = true } = {}) {
  const elements = new Map();
  const el = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  el('image').value = 'tuna-os/flounder:kde';
  el('platform').value = 'linux/amd64';

  const catalogEntry = {
    targetKey: 'flounder:kde:linux/amd64',
    target: { variant: 'flounder', flavor: 'kde', platform: 'linux/amd64' },
    publication: { ref: 'ghcr.io/tuna-os/flounder:kde' },
    availability: { available: true },
    facts: { desktop: 'kde', kernelVer: '6.14', hasSdBoot: false, pkgManager: 'dnf', repoFamily: 'fedora', layerCount: 10, compressedSize: 1_500_000_000 },
    qualification: { status: qualStatus, reason: qualStatus === 'qualified' ? null : 'untested' },
    ...(withPin ? { installer: { ...PIN } } : {}),
  };
  const request = {
    schemaVersion: 1,
    kind: 'build-request',
    customImage: false,
    image: 'ghcr.io/tuna-os/flounder:kde',
    registry: 'https://relay.tunaos.org',
    target: { variant: 'flounder', flavor: 'kde', platform: 'linux/amd64' },
    options: { label: 'TUNAOS', packages: [], flatpaks: [], extraRun: [], outputFilename: 'tunaos-flounder-kde.iso' },
  };
  const logs = [];
  const context = {
    console, Promise, WeakSet, Set, Map, Uint8Array, Number, Boolean, String, Object, JSON,
    BUILDER_CONFIG: builderConfig,
    GUIDED: true,
    manualImageMode: false,
    selectedDdi: null,
    operationSeq: 0,
    currentOp: null,
    tboxCurrentOperation: null,
    facts: null,
    buildResultRevision: 0,
    TboxWriteMedium: writeMedium,
    guidedModel: { leaves: [{ id: 'flounder:kde:linux/amd64', entry: catalogEntry, facets: { desktop: ['kde'] } }] },
    navigator: { storage: { estimate: async () => ({ quota: freeGB * 1e9, usage: 0 }) } },
    $: el,
    logs,
    buildCalls: 0,
    validGuidedSelection: () => true,
    isOperationBusy: () => false,
    setOperationBusy() {},
    updateShim() {},
    askNotify() {},
    parseCuratedTunaRef: () => ({ variant: 'flounder', flavor: 'kde' }),
    normalizePlatformForVariant: (_v, p) => p,
    buildRequestFromForm: () => ({
      request,
      catalogEntry,
      qualification: { ...catalogEntry.qualification },
      platform: 'linux/amd64',
      rawImage: 'tuna-os/flounder:kde',
    }),
    operationMatchesForm: () => true,
    loadCatalogSnapshot: async () => {},
    diagnosticUnqualifiedGrant: () => null,
    strictObservedGrant: () => null,
    renderFactsBadges() {},
    applyDetectedDesktopAndPackaging() {},
    syncOperationOptions() {},
    notify() {},
    renderFallbackCard() {},
    updateShare() {},
    watchEngineMemory: () => () => {},
    observeEngineResets() {},
    performance: { now: () => 0 },
    showCacheSize() {},
    clearBuildResult() {},
    deepFreeze: (x) => x,
    log: (msg) => logs.push(msg),
    loadWasm: async () => { throw new Error('should not load WASM for catalog inspect'); },
    tboxIntrospect: async () => { throw new Error('should not introspect via WASM'); },
    tboxBuildIso: async () => { context.buildCalls++; return 0; },
    tboxBuildIsoWithResult: async () => { context.buildCalls++; return {}; },
    wasmNativeIntrospect: null,
    wasmNativeBuildIso: null,
    wasmNativeBuildIsoWithResult: null,
    tboxLayerCache: { setPrefetchEnabled() {}, acquireBuildLease: () => () => {} },
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(legacySource, context);
  vm.runInContext([
    operationStateSource.slice(operationStateSource.indexOf('function rebuildCurrentOperation'), operationStateSource.indexOf('function syncOperationOptions')),
    appSlice('inspectionStillCurrent', 'function showDeliveryStatus'),
    isoOutputSource.slice(isoOutputSource.indexOf('const MIN_FREE_GB'), isoOutputSource.indexOf('async function finishIsoSink')),
    appSlice('currentInstaller', 'async function checkMediumStorage'),
    appSlice('build', '$("introspect").onclick'),
  ].join('\n'), context);
  context.wasmNativeIntrospect = context.tboxIntrospect;
  context.wasmNativeBuildIso = context.tboxBuildIso;
  context.wasmNativeBuildIsoWithResult = context.tboxBuildIsoWithResult;
  return { c: context, el, logs };
}

test('app.js inspect() on a qualified, ungated installer-pinned cell enables the fallback-labelled #build', async () => {
  const { c, el } = createAppHarness({ qualStatus: 'qualified', freeGB: 20, withPin: true });
  await c.inspect();
  assert.equal(c.currentOp.ready, true);
  assert.equal(el('build').disabled, false, 'fallback build follows the legacy gates only');
  assert.equal(el('build').textContent, 'Build the old live ISO (fallback)');
  assert.match(el('stage').textContent, /prepared installer image/i);
  assert.equal(el('mediumcard').classList.contains('hidden'), false);
});

test('app.js inspect() on an unqualified or low-storage installer-pinned cell directs to the medium card', async () => {
  const { c, el } = createAppHarness({ qualStatus: 'unqualified', freeGB: 3, withPin: true });
  await c.inspect();
  assert.equal(el('build').disabled, true);
  assert.match(el('stage').textContent, /prepared installer image/i);
  assert.equal(el('mediumcard').classList.contains('hidden'), false);
});

test('app.js build() runs the legacy build on a qualified, ungated installer-pinned cell', async () => {
  const { c } = createAppHarness({ qualStatus: 'qualified', freeGB: 20, withPin: true });
  await c.inspect();
  c.tboxBuildIsoWithResult = async () => { c.buildCalls++; return {}; }; // a stub, not the native export
  c.tboxIntrospect = async () => {};
  await c.build({ write: async () => {}, close: async () => {}, abort: async () => {} });
  assert.equal(c.buildCalls, 1);
});

async function runQuickStart({ freeGB = 0.5, deviceMemory = 2, mediaWriter = null, qualified = false, sizeBytes = PIN.sizeBytes } = {}) {
  const elements = new Map();
  const el = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  const entry = {
    targetKey: 'flounder:kde:linux/amd64',
    target: { variant: 'flounder', flavor: 'kde', platform: 'linux/amd64' },
    publication: { ref: 'ghcr.io/tuna-os/flounder:kde' },
    availability: { available: true },
    qualification: { status: qualified ? 'qualified' : 'unqualified' },
    installer: { ...PIN, sizeBytes },
  };
  const leaf = {
    id: 'flounder:kde:linux/amd64',
    selectable: true,
    source: { kind: 'target' },
    facets: { platform: ['linux/amd64'], edition: ['standard'], hardware: ['generic'], desktop: ['kde'], base: ['flounder'] },
    entry,
  };
  const context = {
    console, Promise, URL, URLSearchParams, Set, Map, Object, Array, Number, String, Boolean, Math,
    WebAssembly: {},
    BUILDER_CONFIG: builderConfig,
    GUIDED: true,
    MIN_FREE_GB: 9.5,
    SHIM: 'https://relay.tunaos.org',
    FLATPAK_DEFAULTS: {},
    TboxWriteMedium: writeMedium,
    guidedModel: {
      defaultSelection: { kind: 'leaf', leaf_id: leaf.id },
      facetPresentation: {
        desktop: { values: [{ id: 'kde', label: 'KDE Plasma', description: '' }] },
        base: { values: [{ id: 'flounder', label: 'Fedora' }] },
      },
      leaves: [leaf],
    },
    guidedPicker: { getSelection: () => leaf, select() {} },
    catalogQualification: (e) => e.qualification,
    isOperationBusy: () => false,
    MutationObserver: class { observe() {} },
    location: { search: '', pathname: '/', origin: 'https://iso.tunaos.org', assign() {}, reload() {} },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, removeItem() {}, setItem() {} },
    navigator: {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      platform: 'Linux x86_64',
      deviceMemory,
      storage: {
        getDirectory: async () => ({}),
        estimate: async () => ({ quota: freeGB * 1e9, usage: 0 }),
      },
    },
    document: {
      querySelector: () => true,
      documentElement: { classList: { contains: () => true, remove() {} } },
      getElementById: el,
      createElement: (tag) => makeElement(tag),
      addEventListener() {},
      removeEventListener() {},
      hidden: false,
    },
    fetch: async () => ({
      ok: true,
      json: async () => ({ schemaVersion: 1, prebuilt: {}, mediaWriter }),
    }),
    addEventListener() {},
    removeEventListener() {},
    showSaveFilePicker: async () => ({}),
    scrollTo() {},
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(legacySource, context);
  vm.runInContext(quickSource, context);
  // Wait for Promise.all([loaded, measureCapability()]).finally(render)
  await new Promise((r) => setTimeout(r, 20));
  return { c: context, el };
}

test('quick-start.js never falls back to legacy browser build for an installer-pinned cell', async () => {
  const { c } = await runQuickStart({ freeGB: 9.6, deviceMemory: 16, qualified: true, sizeBytes: 10_000_000_000 });
  const r = c.tboxQuickRoute();
  assert.notEqual(r.kind, 'browser');
  assert.equal(r.kind, 'local');
});

test('quick-start.js reports installer storage threshold instead of 4 GB memory or 10 GB build limits', async () => {
  const { c, el } = await runQuickStart({ freeGB: 0.5, deviceMemory: 2, qualified: true, mediaWriter: null });
  assert.equal(c.tboxQuickRoute().kind, 'local');
  assert.doesNotMatch(el('quick-meta').textContent, /enough memory/i);
  assert.doesNotMatch(el('quick-meta').textContent, /10 GB/);
  assert.match(el('quick-meta').textContent, /0\.5 GB.*2\.0 GB/);
});

test('quick-start.js app route reason reports installer storage threshold when storage-blocked', async () => {
  const mediaWriter = { version: '0.2.0', assets: { 'linux-x86_64': { url: 'https://github.com/tuna-os/media-writer/releases/download/media-writer-v0.2.0/TunaOS-Media-Writer-Linux-x86_64.flatpak', size: 1000, signed: false } } };
  const { c, el } = await runQuickStart({ freeGB: 0.5, deviceMemory: 2, qualified: false, mediaWriter });
  assert.equal(c.tboxQuickRoute().kind, 'app');
  assert.match(el('quick-app-reason').textContent, /0\.5 GB.*2\.0 GB/);
});
