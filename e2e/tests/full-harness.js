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

// Inspect and build share this total. It is not a bigger overall budget: it is
// the sum of the former fixed 20 + 70 min split, under the same per-test cap.
const SHARED_WAIT_MS = 5_400_000;

// Pure: how long the build may take after an inspect of `inspectMs`. Pull and
// unpack happen in one phase or the other (see builder.spec.js), so the build
// gets what is left of the total, but no more than its own limit `buildMs`.
// With an explicit TBOX_E2E_WAIT_MS or TBOX_E2E_BUILD_WAIT_MS the caller sets
// the split, and `buildMs` applies as given. At least 1 ms, because Playwright
// reads a timeout of 0 as "no timeout".
function buildWaitMs({ inspectMs, buildMs, env }) {
  if (env.TBOX_E2E_WAIT_MS || env.TBOX_E2E_BUILD_WAIT_MS) return buildMs;
  return Math.max(1, Math.min(buildMs, Math.floor(SHARED_WAIT_MS - inspectMs)));
}

// Pure: says that a phase ran out of time, as opposed to stalled or crashed.
// A recent last move means slow; an old one means it was close to wedged.
function timeLimitNote({ what, limitMs, sig, sinceMovedMs }) {
  return `${what} time limit (${Math.round(limitMs / 60_000)} min) ended; ` +
    `progress last moved ${Math.round(sinceMovedMs / 1000)} s ago; stage was at "${sig}"`;
}

module.exports = { removeSavePicker, buildFailedSignature, SHARED_WAIT_MS, buildWaitMs, timeLimitNote };
