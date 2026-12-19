const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  installerForEntry,
  mediumFileName,
  relayRefForInstaller,
  validateInstallerResult,
  writeInstallerImage,
} = require('../app/public/write-medium.js');

const D = (c) => `sha256:${c.repeat(64)}`;
const pin = () => ({
  ref: 'ghcr.io/tuna-os/flounder-installer:stable',
  manifestDigest: D('a'), sha256: D('b'), sizeBytes: 8,
  receiptDigest: D('c'), cosignIdentity: 'https://github.com/tuna-os/tunaOS/.github/workflows/ci.yml@refs/heads/main',
});

test('entries without an installer pin report null; malformed pins report null', () => {
  assert.equal(installerForEntry({}), null);
  assert.equal(installerForEntry({ installer: null }), null);
  assert.equal(installerForEntry({ installer: { ...pin(), sizeBytes: -1 } }), null);
  assert.equal(installerForEntry({ installer: { ...pin(), sha256: 'nope' } }), null);
  assert.equal(installerForEntry({ installer: { ...pin(), cosignIdentity: '  ' } }), null);
});

test('a well-formed pin is accepted and frozen', () => {
  const got = installerForEntry({ installer: pin() });
  assert.equal(got.ref, pin().ref);
  assert.equal(got.sizeBytes, 8);
  assert.ok(Object.isFrozen(got));
});

test('file names stem from the installer reference', () => {
  assert.equal(mediumFileName(pin()), 'flounder-stable-installer.iso');
  assert.equal(mediumFileName({ ref: 'ghcr.io/tuna-os/flounder-installer@sha256:' + 'd'.repeat(64) }), 'flounder-installer.iso');
});

test('relayRefForInstaller rewrites ghcr.io to the CORS relay and pins manifestDigest', () => {
  assert.equal(
    relayRefForInstaller(pin(), 'https://relay.tunaos.org'),
    `relay.tunaos.org/tuna-os/flounder-installer@${D('a')}`,
  );
  assert.equal(
    relayRefForInstaller({ ...pin(), ref: `ghcr.io/tuna-os/installer@${D('d')}` }, 'http://127.0.0.1:8787/'),
    `127.0.0.1:8787/tuna-os/installer@${D('a')}`,
  );
  assert.equal(
    relayRefForInstaller(pin()),
    `ghcr.io/tuna-os/flounder-installer@${D('a')}`,
  );
  assert.equal(
    relayRefForInstaller({ ...pin(), ref: 'localhost:5000/tuna-os/installer:test' }, 'https://relay.tunaos.org'),
    `localhost:5000/tuna-os/installer@${D('a')}`,
  );
  assert.throws(() => relayRefForInstaller(pin(), 'https://relay.tunaos.org/subpath'), /must not have a path/);
  assert.throws(() => relayRefForInstaller(pin(), 'ftp://relay.tunaos.org'), /unsupported relay protocol/);
});

test('result validation refuses size and digest drift', () => {
  const ok = { totalSize: 8, sha256: D('b'), manifestDigest: D('a') };
  assert.deepEqual(validateInstallerResult(pin(), ok, 8).rawSha256, D('b'));
  assert.throws(() => validateInstallerResult(pin(), { ...ok, sha256: D('e') }, 8), /digest mismatch/);
  assert.throws(() => validateInstallerResult(pin(), { ...ok, totalSize: 7 }, 7), /size mismatch/);
  assert.throws(() => validateInstallerResult(pin(), { ...ok, manifestDigest: D('e') }, 8), /manifest digest mismatch/);
  assert.throws(() => validateInstallerResult(pin(), null, 0), /no result/);
});

test('writeInstallerImage passes tboxWriteMedium contract, streams in order, and restores tboxOnProgress', async () => {
  const seen = [];
  let closed = 0;
  let truncated = null;
  const controller = new AbortController();
  const prevProgress = () => {};
  globalThis.tboxOnProgress = prevProgress;

  const impl = async (ref, opts, sink) => {
    assert.equal(ref, `relay.tunaos.org/tuna-os/flounder-installer@${D('a')}`);
    assert.equal(opts.signal, controller.signal);
    assert.equal(typeof sink.write, 'function');
    assert.equal(typeof sink.close, 'function');
    sink.truncate(8);
    await sink.write(new Uint8Array([1, 2, 3]));
    globalThis.tboxOnProgress('write-medium', 3, 8);
    await sink.write(new Uint8Array([4, 5, 6, 7, 8]));
    globalThis.tboxOnProgress('write-medium', 8, 8);
    await sink.close();
    return { totalSize: 8, sha256: D('b'), manifestDigest: D('a'), readBack: false };
  };
  const progress = [];
  const receipt = await writeInstallerImage({
    installer: pin(),
    registry: 'https://relay.tunaos.org',
    signal: controller.signal,
    sink: {
      truncate: (n) => { truncated = n; },
      write: async (u8) => { seen.push(...u8); },
      close: async () => { closed++; },
    },
    onProgress: (p) => { progress.push(p); },
    impl,
  });
  assert.equal(truncated, 8);
  assert.equal(closed, 1);
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(receipt, { installerDigest: D('a'), rawSha256: D('b'), bytesWritten: 8 });
  assert.deepEqual(progress, [
    { stage: 'write-medium', done: 3, total: 8 },
    { stage: 'write-medium', done: 8, total: 8 },
  ]);
  assert.equal(globalThis.tboxOnProgress, prevProgress);
  delete globalThis.tboxOnProgress;
});

test('writeInstallerImage supports FileSystemFileHandle sinks', async () => {
  const seen = [];
  let closed = 0;
  const handle = {
    createWritable: async () => ({
      write: async (u8) => { seen.push(...u8); },
      close: async () => { closed++; },
    }),
    getFile: async () => ({ size: 8 }),
  };
  const receipt = await writeInstallerImage({
    installer: pin(),
    sink: handle,
    impl: async (_ref, _opts, sink) => {
      const w = await sink.createWritable();
      await w.write(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
      await w.close();
      await sink.getFile();
      return { totalSize: 8, sha256: D('b'), manifestDigest: D('a'), readBack: true };
    },
  });
  assert.equal(closed, 1);
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(receipt.bytesWritten, 8);
});

test('writeInstallerImage fails without an engine export or sink', async () => {
  const saved = globalThis.tboxWriteMedium;
  delete globalThis.tboxWriteMedium;
  try {
    await assert.rejects(
      () => writeInstallerImage({ installer: pin(), sink: { write: async () => {}, close: async () => {} } }),
      /no write-medium support/,
    );
    await assert.rejects(
      () => writeInstallerImage({ installer: pin(), impl: async () => ({}) }),
      /no byte sink/,
    );
  } finally {
    if (saved !== undefined) globalThis.tboxWriteMedium = saved;
  }
});
