const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const catalog = require('../app/public/catalog.js');
const snapshot = require('../app/public/catalog-snapshot.json');

test('DEFAULT_CATALOG_SNAPSHOT matches catalog-snapshot.json', () => {
  assert.deepEqual(catalog.DEFAULT_CATALOG_SNAPSHOT, snapshot);
  assert.equal(globalThis.tboxGetCatalogSnapshot().snapshotDigest, snapshot.snapshotDigest);
});

test('parseCuratedTunaRef parses curated short and qualified refs and rejects foreign orgs', () => {
  assert.deepEqual(catalog.parseCuratedTunaRef('yellowfin:gnome'), { variant: 'yellowfin', flavor: 'gnome' });
  assert.deepEqual(catalog.parseCuratedTunaRef('tuna-os/bonito:kde-hwe'), { variant: 'bonito', flavor: 'kde-hwe' });
  assert.deepEqual(catalog.parseCuratedTunaRef('ghcr.io/tuna-os/marlin:niri'), { variant: 'marlin', flavor: 'niri' });
  assert.equal(catalog.parseCuratedTunaRef('ghcr.io/ublue-os/aurora:stable'), null);
  assert.equal(catalog.parseCuratedTunaRef('quay.io/example/os:latest'), null);
  assert.equal(catalog.parseCuratedTunaRef('yellowfin'), null);
  assert.equal(catalog.parseCuratedTunaRef(''), null);
});

test('platform and target metadata helpers preserve defaults and CPU baselines', () => {
  assert.equal(catalog.defaultPlatformForVariant('yellowfin'), 'linux/amd64');
  assert.equal(catalog.cpuBaselineForTarget('yellowfin', 'linux/amd64'), 'x86-64');
  assert.equal(catalog.cpuBaselineForTarget('skipjack', 'linux/amd64'), 'x86-64-v3');
  assert.equal(catalog.cpuBaselineForTarget('wahoo', 'linux/amd64'), 'x86-64-v3');
  assert.equal(catalog.cpuBaselineForTarget('yellowfin', 'linux/amd64/v2'), 'x86-64-v2');
  assert.equal(catalog.cpuBaselineForTarget('yellowfin', 'linux/amd64/v3'), 'x86-64-v3');
  assert.equal(catalog.cpuBaselineForTarget('yellowfin', 'linux/arm64'), 'armv8-a');
  assert.equal(catalog.hardwareScopeForFlavor('gnome-asahi'), 'apple-silicon');
  assert.equal(catalog.hardwareScopeForFlavor('gnome-t2'), 'apple-t2');
  assert.equal(catalog.hardwareScopeForFlavor('gnome-nvidia'), 'generic');
  assert.equal(catalog.platformSlug('linux/amd64/v2'), 'amd64-v2');
});

test('normalizePlatformForVariant and findCatalogEntry resolve published targets and v2 fallback', () => {
  assert.equal(catalog.normalizePlatformForVariant('yellowfin', 'linux/amd64/v2'), 'linux/amd64/v2');
  assert.equal(catalog.normalizePlatformForVariant('bonito', 'linux/amd64/v2'), 'linux/amd64');
  assert.equal(catalog.normalizePlatformForVariant('yellowfin', 'invalid'), 'linux/amd64');

  const v2Entry = catalog.findCatalogEntry('yellowfin', 'gnome', 'linux/amd64/v2');
  assert.equal(v2Entry?.targetKey, 'yellowfin:gnome:linux/amd64/v2');

  const fallbackEntry = catalog.findCatalogEntry('bonito', 'gnome', 'linux/amd64/v2');
  assert.equal(fallbackEntry?.targetKey, 'bonito:gnome:linux/amd64');
});

function loadClassicCatalogContext(fetchImpl) {
  const code = fs.readFileSync(path.join(__dirname, '../app/public/catalog.js'), 'utf8');
  const calls = [];
  const sandbox = {
    URL,
    Promise,
    Set,
    Array,
    Number,
    String,
    Boolean,
    Object,
    Date,
    RegExp,
    fetch: fetchImpl,
    refreshConfiguredChoices: () => calls.push('refreshConfiguredChoices'),
    renderEditions: () => calls.push('renderEditions'),
    invalidateOperation: (reason) => calls.push(`invalidateOperation:${reason}`),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { sandbox, calls };
}

test('loadCatalogSnapshot updates snapshot and refreshes UI without invalidating active operations', async () => {
  const updated = structuredClone(snapshot);
  updated.targets = updated.targets.slice(0, 1);
  const { sandbox, calls } = loadClassicCatalogContext(async () => ({
    ok: true,
    json: async () => updated,
  }));

  const loaded = await sandbox.loadCatalogSnapshot();
  assert.equal(loaded.targets.length, 1);
  assert.equal(sandbox.tboxGetCatalogSnapshot().targets.length, 1);
  assert.deepEqual(calls, ['refreshConfiguredChoices', 'renderEditions']);
});

test('tboxSetCatalogSnapshot updates snapshot, refreshes UI, and invalidates operation; ignores invalid docs', () => {
  const updated = structuredClone(snapshot);
  updated.targets = [];
  const { sandbox, calls } = loadClassicCatalogContext(async () => ({ ok: false }));

  sandbox.tboxSetCatalogSnapshot({ schemaVersion: 2, kind: 'catalog-snapshot', targets: [] });
  assert.equal(sandbox.tboxGetCatalogSnapshot().targets.length, snapshot.targets.length);
  assert.deepEqual(calls, []);

  sandbox.tboxSetCatalogSnapshot(updated);
  assert.equal(sandbox.tboxGetCatalogSnapshot().targets.length, 0);
  assert.deepEqual(calls, [
    'refreshConfiguredChoices',
    'renderEditions',
    'invalidateOperation:catalog-updated',
  ]);
});
