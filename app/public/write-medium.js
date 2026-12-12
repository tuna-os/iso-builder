/* Installer medium writer: fetch, verify and save the prepared image.
 *
 * CI builds the installer medium once and publishes it as an OCI image on
 * ghcr.io (tuna-os/tunaOS#4905, ADR 0018). The browser builds nothing: it
 * streams the image's chunks through the relay into a file the user picks.
 * The file holds the same bytes as the raw medium, so it boots as an ISO
 * and also works with `dd`.
 *
 * The engine export this module calls is `tboxWriteMedium` in
 * `tacklebox/cmd/tbwasm/writemedium.go` (landed in tuna-os/tacklebox#513,
 * pinned at v0.2.0 in `native/go.mod`):
 *
 *   result = await tboxWriteMedium(
 *     ref,            // digest-pinned registry ref ("<relayHost>/<repo>@sha256:...")
 *     { signal },     // optional AbortSignal; opts must be an object
 *     sink,           // FileSystemWritableFileStream or FileSystemFileHandle
 *   );
 *   // Progress reports via globalThis.tboxOnProgress("write-medium", done, total).
 *   // result: { manifestDigest, totalSize, sha256: "sha256:…", chunksWritten, chunksSkipped, readBack }
 *
 * The chunk contract (media types, chunk table, verification order) is
 * tacklebox docs/write-medium.md, "Image contract (v1)". Memory use is
 * constant: chunks stream to the sink, and the engine holds one 1 MiB staging
 * buffer. A stream needs only the file size: no 4 GiB engine memory hold, no
 * layer cache, no second copy for spooling.
 */
(function (root) {
  'use strict';

  const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
  const OCI_REF_RE = /^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})$/;

  function fail(message) { throw new Error(`Installer medium: ${message}`); }

  // The catalog pins one installer image per cell (tuna-os/tunaOS#4910
  // publishes it by digest after the strict harness passes). Anything
  // missing or malformed means "no installer medium for this cell", never a
  // guessed reference.
  function installerForEntry(entry) {
    const installer = entry && entry.installer;
    if (installer === undefined || installer === null) return null;
    if (typeof installer !== 'object' || Array.isArray(installer)) return null;
    const { ref, manifestDigest, sha256, sizeBytes, receiptDigest, cosignIdentity } = installer;
    if (typeof ref !== 'string' || !OCI_REF_RE.test(ref)) return null;
    if (typeof manifestDigest !== 'string' || !DIGEST_RE.test(manifestDigest)) return null;
    if (typeof sha256 !== 'string' || !DIGEST_RE.test(sha256)) return null;
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) return null;
    if (typeof receiptDigest !== 'string' || !DIGEST_RE.test(receiptDigest)) return null;
    if (typeof cosignIdentity !== 'string' || !cosignIdentity.trim()) return null;
    return Object.freeze({ ref, manifestDigest, sha256, sizeBytes, receiptDigest, cosignIdentity: cosignIdentity.trim() });
  }
  function shortDigest(digest) {
    return typeof digest === 'string' && DIGEST_RE.test(digest) ? `${digest.slice(0, 12)}…` : 'unknown';
  }
  function mediumFileName(installer) {
    const ref = typeof installer?.ref === 'string' ? installer.ref : installer;
    const m = /\/([^/:@]+?)(-installer)?(?::([^/@]+))?(@sha256:[0-9a-f]{64})?$/.exec(ref || '');
    if (!m) return 'tunaos-installer.iso';
    const stem = (m[1] || 'tunaos').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^-+/, '') || 'tunaos';
    const tag = m[3] ? `-${m[3].replace(/[^A-Za-z0-9_.-]+/g, '_')}` : '';
    return `${stem}${tag}-installer.iso`;
  }

  function relayHost(registry) {
    if (typeof registry !== 'string' || !registry.trim()) return null;
    const trimmed = registry.trim();
    let url;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    } catch {
      fail(`invalid relay URL: ${registry}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      fail(`unsupported relay protocol ${url.protocol}`);
    }
    if (url.pathname && url.pathname !== '/') {
      fail(`relay URL must not have a path: ${registry}`);
    }
    return url.host;
  }

  // `tboxWriteMedium` parses the registry base URL directly from `ref`
  // (`medium.ParseRegistryRef`), so browser callers rewrite `ghcr.io` to the
  // CORS relay host and always pin the catalog manifest digest.
  function relayRefForInstaller(installer, registry) {
    if (!installer || typeof installer !== 'object') fail('no installer pin');
    if (typeof installer.ref !== 'string' || !OCI_REF_RE.test(installer.ref)) fail('invalid installer ref');
    if (typeof installer.manifestDigest !== 'string' || !DIGEST_RE.test(installer.manifestDigest)) {
      fail('invalid installer manifest digest');
    }
    const slash = installer.ref.indexOf('/');
    const host = installer.ref.slice(0, slash);
    const repo = installer.ref.slice(slash + 1)
      .replace(/@sha256:[0-9a-f]{64}$/, '')
      .replace(/:[^/]*$/, '');
    const shim = relayHost(registry);
    const effectiveHost = host === 'ghcr.io' && shim ? shim : host;
    return `${effectiveHost}/${repo}@${installer.manifestDigest}`;
  }

  // The engine's own checks (per-chunk digests, stream hash, read-back) stay
  // inside the engine. This validates the engine's receipt against the
  // catalog pin before the page records or delivers anything.
  function validateInstallerResult(installer, result, writtenBytes) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) fail('engine returned no result');
    const { totalSize, sha256, manifestDigest } = result;
    if (!Number.isSafeInteger(totalSize) || totalSize <= 0 || totalSize !== writtenBytes) {
      fail(`invalid ISO byte count (engine said ${String(totalSize)}, sink took ${writtenBytes})`);
    }
    if (totalSize !== installer.sizeBytes) {
      fail(`size mismatch: wrote ${totalSize} bytes, the catalog pins ${installer.sizeBytes}`);
    }
    if (typeof sha256 !== 'string' || !DIGEST_RE.test(sha256)) fail('engine returned no raw image digest');
    if (sha256 !== installer.sha256) fail('installer image digest mismatch: these are not the bytes CI qualified');
    if (manifestDigest !== undefined && manifestDigest !== installer.manifestDigest) fail('manifest digest mismatch');
    // The receipt records the installer image digest and the raw sha256.
    return Object.freeze({ installerDigest: installer.manifestDigest, rawSha256: sha256, bytesWritten: totalSize });
  }

  function isWritableSink(sink) {
    return Boolean(sink && typeof sink === 'object' &&
      (typeof sink.write === 'function' || typeof sink.createWritable === 'function'));
  }

  async function writeInstallerImage({ installer, sink, registry, signal, onProgress, impl }) {
    if (!installer || typeof installer !== 'object') fail('no installer pin');
    if (!isWritableSink(sink)) fail('no byte sink');
    const run = impl || root.tboxWriteMedium;
    if (typeof run !== 'function') {
      fail('this engine build has no write-medium support (tboxWriteMedium missing): hard-refresh to load the current tbox.wasm');
    }
    const targetRef = relayRefForInstaller(installer, registry);
    let writtenBytes = 0;
    const wrapWritable = (w) => {
      const wrapped = {
        write: async (u8) => {
          if (!(u8 instanceof Uint8Array)) fail('engine sent a non-byte chunk');
          writtenBytes += u8.byteLength;
          if (!Number.isSafeInteger(writtenBytes)) fail('byte count overflow');
          return await w.write(u8);
        },
        close: () => w.close(),
      };
      if (typeof w.truncate === 'function') wrapped.truncate = (size) => w.truncate(size);
      if (typeof w.abort === 'function') wrapped.abort = () => w.abort();
      return wrapped;
    };
    const countingSink = typeof sink.createWritable === 'function'
      ? {
          createWritable: async () => wrapWritable(await sink.createWritable()),
          ...(typeof sink.getFile === 'function' ? { getFile: () => sink.getFile() } : {}),
        }
      : wrapWritable(sink);

    const hasProgress = typeof onProgress === 'function';
    const prevOnProgress = root.tboxOnProgress;
    if (hasProgress) {
      root.tboxOnProgress = (stage, done, total) => {
        if (stage === 'write-medium' || stage === 'fetch' || stage === 'verify') {
          onProgress({ stage, done, total });
        } else if (typeof prevOnProgress === 'function') {
          prevOnProgress(stage, done, total);
        }
      };
    }
    try {
      const opts = signal ? { signal } : {};
      const result = await run(targetRef, opts, countingSink);
      return validateInstallerResult(installer, result, writtenBytes);
    } finally {
      if (hasProgress) {
        if (prevOnProgress === undefined) delete root.tboxOnProgress;
        else root.tboxOnProgress = prevOnProgress;
      }
    }
  }

  const api = {
    installerForEntry,
    shortDigest,
    mediumFileName,
    relayRefForInstaller,
    validateInstallerResult,
    writeInstallerImage,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TboxWriteMedium = api;
})(globalThis);
