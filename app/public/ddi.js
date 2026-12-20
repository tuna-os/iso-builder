// DDI build boundary (#195 phase 7). Classic script: uses app.js globals
// (BUILDER_CONFIG, selectedDdi, SHIM, log, notify, $, ...) when run.
function ddiIsoLabel(rawLabel, channelId) {
  return (rawLabel || channelId.toUpperCase()).toUpperCase().replace(/[^A-Z0-9_]/g, "_");
}

function ddiIsoName(channelId) {
  return `${channelId}-live.iso`;
}

function ddiFailureStage(e) {
  if (/QuotaExceededError|quota exceeded/i.test(String(e))) {
    return "Build failed — this browser ran out of storage space.";
  } else if (e.name === "AbortError") {
    return "Save cancelled — no completed save confirmed. Your setup is preserved; retry when ready.";
  } else if (/download stalled/i.test(String(e))) {
    return "Build failed — the download stopped. Reload the page and try again; parts already downloaded are kept.";
  }
  return "Build failed.";
}

function prepareDdi(ch) {
  if (BUILDER_CONFIG.preview_only) return;
  if (isOperationBusy()) return;
  clearBuildResult();
  selectedDdi = ch;
  $("image").value = "";
  $("buildcard").classList.remove("hidden");
  $("postcard").classList.add("hidden");
  $("facts").classList.add("hidden");
  $("stage").textContent = `${ch.name} — DDI channel, no inspection needed. Ready to build.`;
  $("build").disabled = false;
  updateShare();
}

async function buildDdi(ch) {
  if (BUILDER_CONFIG.preview_only) return;
  if (isOperationBusy()) return;
  clearBuildResult();
  askNotify();
  const releaseLease = globalThis.tboxLayerCache?.acquireBuildLease?.(`ddi-${ch.id}`) || (() => {});
  setOperationBusy(true, "build");
  $("build").disabled = true;
  $("postcard").classList.add("hidden");
  const label = ddiIsoLabel($("label").value, ch.id);
  let stopWatch = () => {};
  let s = null;
  try {
    if (typeof tboxBuildDdiIso !== "function") {
      throw new Error("this engine build has no DDI support (tboxBuildDdiIso missing) — hard-refresh to load the current tbox.wasm");
    }
    await window.loadWasm();
    stopWatch = watchEngineMemory();
    log("fetching systemd-boot (static asset)…");
    const sb = await fetch("systemd-bootx64.efi");
    if (!sb.ok) throw new Error(`systemd-boot asset: ${sb.status}`);
    const sdboot = new Uint8Array(await sb.arrayBuffer());
    const base = ddiBaseUrl(SHIM, ch.id);
    log(`building from DDI channel ${ch.id} via ${base}`);
    const name = ddiIsoName(ch.id);
    s = await isoSink(name);
    if (!s) {
      log("Build cancelled by user.");
      $("stage").textContent = "Build cancelled.";
      return;
    }
    const t0 = performance.now();
    const bytes = await tboxBuildDdiIso({ base, stem: ch.stem, label, sdboot }, (u8) => s.w.write(u8));
    const outputDelivery = await finishIsoSink(s, name);
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    showDeliveryStatus(outputDelivery, bytes, dt);
    log(`iso written: ${bytes} bytes`);
    $("postcard").classList.remove("hidden");
  } catch (e) {
    if (s?.w?.abort) {
      await s.w.abort().catch(() => {});
    }
    $("postcard").classList.add("hidden");
    log("error: " + e);
    $("stage").textContent = ddiFailureStage(e);
    notify(e.name === "AbortError" ? "Save cancelled" : "ISO build failed", String(e).slice(0, 120));
  } finally {
    stopWatch();
    releaseLease();
    setOperationBusy(false, "build");
    $("build").disabled = false;
  }
}

if (typeof module === "object" && module.exports) {
  module.exports = { ddiIsoLabel, ddiIsoName, ddiFailureStage };
}
