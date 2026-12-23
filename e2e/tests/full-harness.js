// Harness helpers for the @full spec.

// Headless Chromium defines window.showSaveFilePicker but rejects it at once
// with AbortError ("The user aborted a request"; run 40231494555). The app
// treats a cancelled export as a failed build (deliberately; see
// build-result.spec.js), so after the ISO was fully written (`phase=iso`) the
// build was reported failed. Removing the picker selects the app's download
// fallback, the same path the "saved tiny download" test exercises.
function removeSavePicker() {
  delete window.showSaveFilePicker;
}

// The app sets this stage text for every terminal build failure. It does not
// say why; the reason is in #log, which describe() reports.
const FAILED_STAGE = /^Build failed/;

function buildFailedSignature(sig) {
  return FAILED_STAGE.test(String(sig || "").split("|")[0]);
}

// Pure: the inspect and build waits for one target. A target outside the
// catalog downloads and unpacks during inspect, a catalog target after the
// build click, so each kind has its own split of the same total. The general
// TBOX_E2E_WAIT_MS and TBOX_E2E_BUILD_WAIT_MS, when set, win for both kinds;
// the caller has already read them into `catalog`.
function phaseBudgets({ cataloged, env, catalog, uncataloged }) {
  return {
    inspectMs: cataloged || env.TBOX_E2E_WAIT_MS ? catalog.inspectMs : uncataloged.inspectMs,
    buildMs: cataloged || env.TBOX_E2E_BUILD_WAIT_MS ? catalog.buildMs : uncataloged.buildMs,
  };
}

// Pure: says that a phase ran out of time, as opposed to stalled or crashed.
// A recent last move means slow; an old one means it was close to wedged.
function timeLimitNote({ what, limitMs, sig, sinceMovedMs }) {
  return `${what} time limit (${Math.round(limitMs / 60_000)} min) ended; ` +
    `progress last moved ${Math.round(sinceMovedMs / 1000)} s ago; stage was at "${sig}"`;
}

module.exports = { removeSavePicker, buildFailedSignature, phaseBudgets, timeLimitNote };
