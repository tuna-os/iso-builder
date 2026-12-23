// Catalog selection/inspection uses the real app and layer cache. Small builds
// replace only engine and file-sink boundaries; @full uses the real WASM engine.
//
// The @walkthrough tests double as the documentation pipeline: every
// screenshot lands in ../../../../docs/iso-builder/ and is embedded by
// docs/iso-builder-guide.md. Regenerate with `npm run walkthrough`
// (or the iso-builder-e2e workflow), then commit the refreshed images.
//
// TBOX_E2E_FULL=1 additionally runs the full ISO build + download —
// heavy (real image in browser memory); off by default in CI.

const { test, expect } = require("./fixtures");
require('./legacy-deployment').useLegacyDeployment(test);
const path = require("path");
const fs = require("fs");
const { qualifiedCatalogFixture } = require("./qualified-catalog-fixture");
const { observeLoadedWasm, loadedWasmMeasurement, hashSavedIso, buildOperationIdentity, completedBuildResult, diagnosticRecord, observeRegistryTransfers, observeConsumedBuildInputs, completedInputMeasurements, observeFrontendResponses, browserObservedInputRecord, captureExecutingSource, finalizeExecutingSource } = require("./build-measurements");
const { removeSavePicker, buildFailedSignature, phaseBudgets, timeLimitNote } = require("./full-harness");
const { diagnosticGrantFromEnv, installDiagnosticGrant, strictObservedGrantFromEnv, installStrictObservedGrant, resolveLiveDigests, resolveLiveOverlayPins, catalogEntryFor, pageImageFor, refreshDiagnosticSnapshot, parseGateRefusal, gateRefusalMessage, gateRefusalSummary, staleOverlaySummary } = require("./diagnostic-gate");
const { campaignValue, pairEnvironment, digest: pairDigest } = require("./pair-protocol");
const CATALOG = require("../../app/public/catalog-snapshot.json");

const SHOTS = process.env.TBOX_E2E_SHOTS
  ? path.resolve(process.env.TBOX_E2E_SHOTS)
  : path.resolve(__dirname, "../screenshots");
// sailfin:base: smallest clean image with kernel + systemd-boot
// (guppy:base ships a /tmp build tree — tunaOS#672).
const IMAGE = process.env.TBOX_E2E_IMAGE || "tuna-os/sailfin:base";
// Per-phase budget for @full: one for inspect (pull + unpack), one for the
// build. Both scale with payload, and the first sweep proved 10 min only
// ever fit the baseline — sailfin:base is 1.5 GB of compressed layers and
// inspects in ~4 min, but the editions the picker offers run to 4.8 GB
// (bonito:kde) and 3.8 GB (yellowfin:gnome). Those two cells timed out on
// image size with 35 of the job's 45 minutes of Playwright budget unused.
// Two phases at this budget still fit under that per-test cap.
//
// This is an upper bound for work that is slow, not a wait for work that is
// dead. See the watchdogs below.
const WAIT_MS = Number(process.env.TBOX_E2E_WAIT_MS || 1_200_000);
// The build click budget is separate because a catalog-pinned target defers the
// layer pull and unpack to the build click (the catalog inspect is instant).
// Measured (run 40229060979, skipjack:gnome, 1.8 GB / 65 layers on a hosted
// runner): unpack 10 min, overlay+EROFS 8 min, so "Streaming ISO" began 18.5
// min after the click and the 20 min download wait ended 50 s later with the
// ISO still being written. That was a spent budget, not a stalled engine.
// yellowfin:kde (6.4 GB ISO) needed 44 min 51 s in run 43233767372 and ran out
// of the 45 min wait in runs 43219283448 and 43260171968 with the engine still
// writing, so the build gets 70 min. inspect 20 + build 70 stays under the
// 95 min per-test cap in the justfile's full-build recipe.
const BUILD_WAIT_MS = Number(process.env.TBOX_E2E_BUILD_WAIT_MS || 4_200_000);
// The split above fits only catalog targets. A target outside the catalog (the
// reference cells) has no pinned facts, so inspect itself does the complete
// download and unpack: in run 51273148225 ublue-os/aurora:stable was still
// moving, at layer part 216 of 256, when the 20 min inspect wait ended. Such a
// target gets 40 + 50 min instead of 20 + 70: the same 90 min total, under the
// same per-test cap. TBOX_E2E_WAIT_MS and TBOX_E2E_BUILD_WAIT_MS still win.
const UNCATALOGED_WAIT_MS = Number(process.env.TBOX_E2E_UNCATALOGED_WAIT_MS || 2_400_000);
const UNCATALOGED_BUILD_WAIT_MS = Number(process.env.TBOX_E2E_UNCATALOGED_BUILD_WAIT_MS || 3_000_000);
// The engine is a Go binary on wasm32, so the unpacked tree, the EROFS
// image and the ISO all share one 4 GiB linear-memory address space. Every
// red cell in the first full sweep was that one ceiling:
//
//   flounder:xfce    `runtime: out of memory: cannot allocate 4194304-byte
//                    block (4257021952 in use)` + `exit code: 2` while
//                    authoring the ISO: 3.97 GiB in use, 1.0 GB of layers.
//   bonito:kde       counter frozen at layer 38/65, silently, forever.
//   yellowfin:gnome  same, at 47/65. Both had consumed ~1.9 GB of
//                    compressed layers, which is where this image set
//                    expands past 4 GiB.
//   sailfin:gnome    1.6 GB, the only edition that fits. Passes in 5 min.
//
// Both shapes are terminal, and a dead engine still serves DOM queries, so
// waiting one out just relabels it: `Received: disabled` after 20 min, or a
// download that never comes after 20 more. These two watchdogs cut that to
// the moment the engine says it died, or to the moment progress stops.
//
// A frozen counter means wedged, not slow: unpack ticks once per layer and
// the fastest edition clears all 65 in ~2 min, so this only has to outlast
// the single largest layer (556 MB in bonito:kde).
const STALL_MS = Number(process.env.TBOX_E2E_STALL_MS || 300_000);
// The build phase gets a looser budget on purpose. Its stages (EROFS
// authoring, ESP, ISO streaming) hold one label for minutes and only the
// progress bar moves underneath, and how finely the engine ticks it there
// isn't something a green run has ever shown, because the old heartbeat
// stopped at the end of inspect, so every passing build was unobserved. The
// death detector is what actually caught the build-phase OOM; this is a
// backstop, and a backstop that fails a healthy 5 GB build is worse than
// one that takes 10 min to fire.
const BUILD_STALL_MS = Number(process.env.TBOX_E2E_BUILD_STALL_MS || 600_000);

function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  return page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
}

// "tuna-os/bonito:kde" -> "bonito-kde", for filenames.
const slug = (ref) => ref.replace(/^.*\//, "").replace(/[^a-zA-Z0-9]+/g, "-");

// Keep the real catalog loader and layer cache in these tests. Only build-engine
// calls and the file-picker boundary are replaced for small, deterministic builds.
async function inspectPreset(page) {
  await page.getByText("Use a custom container image").click();
  await page.locator("#introspect").click();
}

test.describe("iso builder", () => {
  test("page loads with the edition picker @walkthrough", async ({ page }) => {
    await page.goto("/?customize=1");
    await expect(page).toHaveTitle(/TunaOS ISO Builder/);
    // Primary path is the picker: a base-variant dropdown + desktop chips.
    await expect(page.locator("#variant")).toBeHidden();
    await expect(page.locator("#editions .edition")).not.toHaveCount(0);
    await shot(page, "01-home.png");
  });

  test("picking an edition fills the image ref (no typing)", async ({ page }) => {
    await page.goto("/?customize=1");
    // Selecting a base re-renders its desktop chips; clicking one sets the
    // image ref as <variant>:<desktop> — the zero-typing default flow.
    await page.locator("#base-options > summary").click();
    await page.locator("#variant").selectOption("bonito");
    const chip = page.locator('#editions .edition[data-de="kde"]');
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page.locator("#image")).toHaveValue("bonito:kde");
    await expect(chip).toHaveClass(/selected/);
    await expect(page.locator("#facts")).toBeHidden();
    await page.locator("#introspect").click();
    await expect(page.locator("#facts .badge.de")).toContainText("kde");
  });

  test("url params prefill the form and reflect in the picker", async ({ page }) => {
    await page.goto("/?image=bonito:kde&label=DEMO&flatpaks=org.example.App");
    await expect(page.locator("#image")).toHaveValue("bonito:kde");
    await expect(page.locator("#variant")).toHaveValue("bonito");
    await expect(page.locator("#label")).toHaveValue("DEMO");
    await expect(page.locator("#fplist")).toContainText("org.example.App");
    await expect(page.locator("#share")).toContainText("image=bonito");
  });

  test("deep-link preset selects target and catalog inspect transfers zero image layers", async ({ page }) => {
    const fixtureCatalog = await qualifiedCatalogFixture(page);
    const blobRequests = [];
    const manifestRequests = [];
    page.on("request", (req) => {
      const url = req.url();
      if (/\/v2\/.*\/blobs\//.test(url)) blobRequests.push(url);
      if (/\/v2\/.*\/manifests\//.test(url)) manifestRequests.push(url);
    });

    await page.goto("/?variant=yellowfin&flavor=gnome&platform=linux%2Famd64%2Fv2");
    await expect(page.locator("#variant")).toHaveValue("yellowfin");
    await expect(page.locator("#platform")).toHaveValue("linux/amd64/v2");
    await expect(page.locator("#image")).toHaveValue("yellowfin:gnome");
    await expect(page.locator('#editions .edition[data-de="gnome"]')).toHaveClass(/selected/);

    await inspectPreset(page);

    await expect(page.locator("#facts")).toBeVisible();
    const entry = fixtureCatalog.targets.find(
      (target) => target.targetKey === "yellowfin:gnome:linux/amd64/v2",
    );
    await expect(page.locator("#facts")).toContainText(entry.facts.kernelVer);
    await expect(page.locator("#facts")).toContainText(`layers ${entry.facts.layerCount}`);
    await expect(page.locator("#facts")).toContainText(`packaging ${entry.facts.pkgManager}`);
    await expect(page.locator(".badge.de")).toContainText("gnome");
    await expect(page.locator(".badge.platform")).toContainText("linux/amd64/v2");
    await expect(page.locator(".badge.status")).toContainText("qualified");
    await expect(page.locator(".badge.digest")).toContainText("sha256:");
    await expect(page.locator("#build")).toBeEnabled();

    const req = await page.evaluate(() => window.tboxGetBuildRequest());
    expect(req.schemaVersion).toBe(1);
    expect(req.kind).toBe("build-request");
    expect(req.customImage).toBe(false);
    expect(req.image).toBe("ghcr.io/tuna-os/yellowfin:gnome");
    expect(req.target).toEqual({
      variant: "yellowfin",
      flavor: "gnome",
      platform: "linux/amd64/v2",
      cpuBaseline: "x86-64-v2",
      hardwareScope: "generic",
    });
    expect(req.resolvedInputs.platformManifestDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(req.resolvedInputs).toEqual(Object.fromEntries(
      Object.entries(entry.resolvedInputs).map(([key, value]) => [key, value || ""]),
    ));
    expect(blobRequests).toEqual([]);
    expect(manifestRequests).toEqual([]);
  });

  for (const control of ["platform", "variant", "image", "edition"]) {
    test(`changing ${control} after inspect clears readiness and rejects stale builds`, async ({ page }) => {
      await qualifiedCatalogFixture(page);
      await page.goto("/?variant=bonito&flavor=kde&platform=linux%2Famd64");
      await inspectPreset(page);
      await expect(page.locator("#build")).toBeEnabled();
      await expect(page.locator(".badge.de")).toContainText("kde");

      await page.evaluate(() => {
        window.__buildCalls = 0;
        window.tboxBuildIso = async () => { window.__buildCalls++; return 4; };
      });
      if (["platform", "variant"].includes(control)) await page.locator("#base-options > summary").click();
      if (control === "platform") await page.locator("#platform").selectOption("linux/arm64");
      if (control === "variant") await page.locator("#variant").selectOption("sailfin");
      if (control === "image") await page.locator("#image").fill("sailfin:gnome");
      if (control === "edition") await page.locator('#editions .edition[data-de="gnome"]').click();

      await expect(page.locator("#build")).toBeDisabled();
      await expect(page.locator("#facts")).toBeHidden();
      await expect(page.locator("#postcard")).toBeHidden();
      expect(await page.evaluate(() => window.tboxCurrentOperation.ready)).toBe(false);
      // Test the operation guard too, not just the disabled DOM button.
      await page.evaluate(() => window.build());
      expect(await page.evaluate(() => window.__buildCalls)).toBe(0);
      await expect(page.locator("#stage")).toContainText(/Inspect required/i);
    });
  }

  test("published incomplete provenance keeps browser build blocked and preserves local fallback", async ({ page }) => {
    await page.goto("/?variant=yellowfin&flavor=gnome&platform=linux%2Famd64%2Fv2");
    await inspectPreset(page);
    await expect(page.locator(".badge.status")).toContainText("unqualified");
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator("#fallbackcard")).toBeVisible();
    const request = JSON.parse(await page.locator("#fallbackjson").textContent());
    expect(request.target.platform).toBe("linux/amd64/v2");
    expect(request.qualificationId).toBeUndefined();
  });

  test("an unqualified platform displays its status and exact local-build target", async ({ page }) => {
    test.setTimeout(30_000);
    await page.goto("/?variant=yellowfin&flavor=kde&platform=linux%2Farm64");
    await inspectPreset(page);
    await expect(page.locator(".badge.status")).toContainText("unqualified");
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator("#fallbackcard")).toBeVisible();
    const request = JSON.parse(await page.locator("#fallbackjson").textContent());
    expect(request.target).toMatchObject({
      variant: "yellowfin", flavor: "kde", platform: "linux/arm64",
    });
  });

  test("sink write rejection aborts build without reporting Done and surfaces target-preserving fallback", async ({ page }) => {
    await qualifiedCatalogFixture(page);
    await page.goto("/?variant=sailfin&flavor=xfce&platform=linux%2Famd64");
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeEnabled();

    const selectedRequest = await page.evaluate(() => window.tboxGetBuildRequest());

    await page.evaluate(() => {
      window.showSaveFilePicker = async () => ({
        createWritable: async () => ({
          write: async () => {
            throw new Error("sink write error: simulated disk full");
          },
          close: async () => {},
          abort: async () => {
            window.__sinkAborted = true;
          },
        }),
      });
      window.tboxIntrospect = async () => JSON.stringify({ desktop: "xfce" });
      window.tboxBuildIso = async (_opts, writeChunk) => {
        await writeChunk(new Uint8Array([1, 2, 3, 4]));
        return 4;
      };
    });

    await page.locator("#build").click();
    await page.locator("#review-create").click();

    await expect(page.locator("#stage")).toContainText("Build failed — the ISO file could not be saved.");
    await expect(page.locator("#stage")).not.toContainText(/ISO saved|download started/);
    await expect(page.locator("#postcard")).toBeHidden();
    await expect(page.locator("#fallbackcard")).toBeVisible();
    expect(await page.evaluate(() => Boolean(window.__sinkAborted))).toBe(true);

    const fallbackReq = await page.evaluate(() =>
      JSON.parse(document.getElementById("fallbackjson").textContent),
    );
    expect(fallbackReq.image).toBe("ghcr.io/tuna-os/sailfin:xfce");
    expect(fallbackReq.target).toMatchObject({
      variant: "sailfin",
      flavor: "xfce",
      platform: "linux/amd64",
    });
    expect(fallbackReq).toEqual(selectedRequest);
    const downloading = page.waitForEvent("download");
    await page.locator("#downloadrequest").click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("build-request.json");
    expect(JSON.parse(fs.readFileSync(await download.path(), "utf8"))).toEqual(selectedRequest);
  });

  test("completed build saves ISO and populates USB-write guidance with target-specific filename", async ({ page }) => {
    await qualifiedCatalogFixture(page);
    await page.goto("/?variant=bonito&flavor=kde&platform=linux%2Famd64");
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeEnabled();
    const previousRequest = await page.evaluate(() => window.tboxGetBuildRequest());
    await page.locator("#image").fill("sailfin:gnome");
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator("#facts")).toBeHidden();
    await page.locator("#introspect").click();
    await expect(page.locator("#build")).toBeEnabled();

    await page.evaluate(() => {
      window.__writtenChunks = 0;
      window.__suggestedName = null;
      window.showSaveFilePicker = async (opts) => {
        window.__suggestedName = opts.suggestedName;
        return {
          createWritable: async () => ({
            write: async (chunk) => {
              window.__writtenChunks += chunk.byteLength;
            },
            close: async () => { window.__sinkClosed = true; },
            abort: async () => {},
          }),
        };
      };
      window.tboxIntrospect = async (req) => {
        window.__introspectedReq = req;
        return JSON.stringify({ desktop: "gnome" });
      };
      window.tboxBuildIso = async (opts, writeChunk) => {
        window.__builtReq = opts.request;
        globalThis.tboxOnProgress("erofs", 1, 2);
        await new Promise((resolve) => { window.__continueBuild = resolve; });
        await writeChunk(new Uint8Array(2048));
        globalThis.tboxOnProgress("iso", 2, 2);
        return 2048;
      };
    });

    await page.locator("#build").click();
    await page.locator("#review-create").click();
    await expect(page.locator("#stage")).toContainText("Packing the system into the ISO");
    await expect(page.locator("#bar")).toHaveJSProperty("value", 1);
    await expect(page.locator("#postcard")).toBeHidden();
    for (const id of ["variant", "platform", "image", "clearcache"]) {
      await expect(page.locator(`#${id}`)).toBeDisabled();
    }
    expect(await page.evaluate(() => window.tboxLayerCache.hasActiveLease())).toBe(true);
    await page.evaluate(() => window.__continueBuild());

    await expect(page.locator("#stage")).toContainText(/ISO saved|download started/);
    await expect(page.locator("#postcard")).toBeVisible();
    // One next step, not four writers: balenaEtcher, then the brand's own guide.
    await expect(page.locator("#postcard-next")).toContainText("USB stick of 32 GB or larger with balenaEtcher");
    const docs = await page.locator(".site-header nav a", { hasText: "Docs" }).getAttribute("href");
    await expect(page.locator("#postcard-guide")).toHaveAttribute("href", docs);
    await expect(page.locator("#postcard")).not.toContainText(/Ventoy|Rufus|sudo dd/);

    const result = await page.evaluate(() => ({
      suggestedName: window.__suggestedName,
      writtenChunks: window.__writtenChunks,
      request: window.__builtReq,
      inspectedRequest: window.__introspectedReq,
      closed: window.__sinkClosed,
    }));
    expect(result.suggestedName).toBe("tunaos-sailfin-gnome-amd64.iso");
    expect(result.request.options.outputFilename).toBe("tunaos-sailfin-gnome-amd64.iso");
    expect(result.writtenChunks).toBe(2048);
    expect(result.closed).toBe(true);
    expect(result.request.target).toMatchObject({
      variant: "sailfin", flavor: "gnome", platform: "linux/amd64",
    });
    expect(result.inspectedRequest).toEqual(result.request);
    expect(result.request.resolvedInputs.platformManifestDigest).not.toBe(
      previousRequest.resolvedInputs.platformManifestDigest,
    );
    expect(await page.evaluate(() => window.tboxLayerCache.hasActiveLease())).toBe(false);
  });

  test("inspect detects the image and fills flatpak defaults @walkthrough", async ({ page }) => {
    await page.goto("/?customize=1");
    // Published catalog inspection is lightweight; full unpack belongs to @full.
    await page.getByText("Use a custom container image").click();
    // An image the catalog has not qualified: its inspection ends at the local
    // fallback. (sailfin:gnome is qualified, so it would be buildable.)
    await page.locator("#image").fill("sailfin:kde");
    await shot(page, "02-image-entered.png");
    await page.locator("#introspect").click();

    await expect(page.locator("#facts")).toBeVisible();
    await expect(page.locator(".badge.de")).toContainText("kde");
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator("#fallbackcard")).toBeVisible();
    await shot(page, "03-inspected.png");

    // Advanced customization panel: per-DE flatpak defaults are prefilled.
    await page.locator("#apps-options > summary").click();
    expect(await page.locator("#fplist input[type=checkbox]").count()).toBeGreaterThan(0);
    await shot(page, "04-advanced.png");
  });

  test("full build streams a bootable ISO @full", async ({ page }) => {
    test.skip(!process.env.TBOX_E2E_FULL, "set TBOX_E2E_FULL=1 for the full build");
    let registry = null, frontend = null, wallStartedAt = null, pairProtocol = null, ownedOutput = null;
    let activePhase = "preflight", phaseStartedAt = performance.now();
    const attemptStartedAt = phaseStartedAt;
    let phases = { inspectMs: null, buildMs: null, saveMs: null };
    try {
    const executingSourceBefore = await captureExecutingSource();
    await page.addInitScript(observeLoadedWasm);
    await page.addInitScript(observeConsumedBuildInputs);
    await page.addInitScript(removeSavePicker);
    // Test-only, explicit, named-target override of the catalog gate. Null
    // (the default) leaves the production gate untouched.
    let diagnosticPins = null;
    pairProtocol = process.env.TBOX_E2E_PAIR ? { environment: pairEnvironment() } : null;
    const diagnosticGrant = diagnosticGrantFromEnv(process.env, { image: IMAGE, platform: process.env.TBOX_E2E_PLATFORM || undefined });
    const strictObserved = strictObservedGrantFromEnv(process.env, { image: IMAGE, platform: process.env.TBOX_E2E_PLATFORM || undefined });
    // Grants are validated against the target identity (IMAGE, ONLY) and
    // installed for the image the page builds: the published one.
    const pageImage = pageImageFor(CATALOG, IMAGE, process.env.TBOX_E2E_PLATFORM || undefined);
    if (pageImage !== IMAGE) console.log(`${IMAGE} publishes as ${pageImage}; the page builds that image`);
    if (diagnosticGrant) {
      console.log(`DIAGNOSTIC, UNQUALIFIED BUILD requested for ${IMAGE}: result is not a qualification`);
      await page.addInitScript(installDiagnosticGrant, { ...diagnosticGrant, image: pageImage });
    }
    if (strictObserved) {
      console.log(`STRICT OBSERVED BUILD requested for ${IMAGE}: qualification is not assessed`);
      await page.addInitScript(installStrictObservedGrant, { ...strictObserved, image: pageImage });
    }
    if (diagnosticGrant || strictObserved) {
      const entry = catalogEntryFor(CATALOG, IMAGE, process.env.TBOX_E2E_PLATFORM || undefined);
      if (!entry) throw new Error(`diagnostic target ${IMAGE} is not in the catalog snapshot`);
      const live = await resolveLiveDigests({ repository: entry.publication.repository, tag: entry.publication.tag, platform: entry.target.platform });
      if (pairProtocol) campaignValue("source", live);
      // Always look the published overlay up: a target that pins none can still
      // have a stale one published (run 50549295477), which the engine refuses
      // only ~20 minutes into the build.
      const overlayPins = await resolveLiveOverlayPins({ variant: entry.target.variant, flavor: entry.target.flavor, platform: entry.target.platform });
      let refreshed;
      try {
        refreshed = refreshDiagnosticSnapshot(CATALOG, entry.targetKey, live, overlayPins);
      } catch (err) {
        if (err.staleOverlay && process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${staleOverlaySummary(err.staleOverlay)}\n`);
        throw err;
      }
      if (pairProtocol) {
        const overlay = await resolveLiveDigests({ repository: "ghcr.io/tuna-os/live-overlay",
          tag: `${entry.target.variant}-${entry.target.flavor}`, platform: entry.target.platform });
        campaignValue("overlay", overlay);
        refreshed.doc.targets.find(t => t.targetKey === entry.targetKey).resolvedInputs.liveOverlayDigest = overlay.platformManifestDigest;
        pairProtocol.source = live;
        pairProtocol.overlay = overlay;
      }
      diagnosticPins = refreshed.record;
      console.log(`diagnostic pin refresh for ${entry.targetKey}: ${JSON.stringify(refreshed.record)}`);
      await page.route("**/catalog-snapshot.json", (route) => route.fulfill({ json: refreshed.doc }));
    }
    const initrd = process.env.TBOX_E2E_INITRD_URL || "";
    const cataloged = catalogEntryFor(CATALOG, IMAGE, process.env.TBOX_E2E_PLATFORM || undefined) !== null;
    const budgets = phaseBudgets({
      cataloged,
      env: process.env,
      catalog: { inspectMs: WAIT_MS, buildMs: BUILD_WAIT_MS },
      uncataloged: { inspectMs: UNCATALOGED_WAIT_MS, buildMs: UNCATALOGED_BUILD_WAIT_MS },
    });
    console.log(`budgets for ${IMAGE} (${cataloged ? "in" : "not in"} the catalog): inspect ${budgets.inspectMs} ms, build ${budgets.buildMs} ms`);

    // Without these, a stalled inspect reports only `Received: disabled` —
    // identical output whether the unpack is merely slow or threw. The
    // engine's own diagnostics all go to console / #stage / #log.
    //
    // wasm_exec.js relays the Go runtime's fatal output verbatim, so the
    // panic that kills the engine arrives here as ordinary console lines.
    // Catching it is the difference between "OOM at 3.97 GiB while authoring
    // the ISO" and a bare 20-minute timeout on a download event.
    //
    // Matched narrowly, on the Go runtime's own fatal markers and a non-zero
    // wasm exit: console errors are not automatically fatal here (the green
    // sailfin:gnome cell logs a benign resource 404), and treating them as
    // fatal would fail healthy builds. A pageerror does count, because
    // inspect() and build() catch their own failures into #log, so an
    // exception escaping to window.onerror leaves nothing to recover.
    //
    // `!!! tbox failed:` is the engine's own terminal-failure line (stdout,
    // relayed by wasm_exec.js). It is deterministic, not a crash: the page stays
    // alive serving "Build failed.", so without this marker the run only dies
    // when the stall watchdog gives up. The first aurora-stable cell spent 10
    // idle minutes exactly that way, with the actual reason ("image ships no
    // systemd-boot ... need a supplied one") buried in the log tail instead
    // of the error title.
    let death = null;
    const watchLine = (line) => {
      if (!death && /fatal error:|runtime: out of memory|^\[pageerror\]|panic: |exit code: [1-9]|!!! tbox failed:/m.test(line)) {
        death = line.trim();
      }
    };
    page.on("console", (m) => {
      const line = `[browser:${m.type()}] ${m.text()}`;
      console.log(line);
      watchLine(line);
    });
    page.on("pageerror", (e) => {
      const line = `[pageerror] ${e.message}`;
      console.log(line);
      watchLine(line);
    });

    // Registry blob transfers the browser makes for this build (page and
    // layer-download worker), from navigation on. Wall time starts here too.
    registry = observeRegistryTransfers(page.context());
    frontend = observeFrontendResponses(page);
    wallStartedAt = performance.now();
    activePhase = "navigation"; phaseStartedAt = wallStartedAt;
    await page.goto(`/?image=${encodeURIComponent(pageImage)}&autodl=1&autorun=1${initrd ? `&initrd=${encodeURIComponent(initrd)}` : ""}`);
    activePhase = "inspect"; phaseStartedAt = performance.now();

    const stageText = () => page.locator("#stage").textContent().catch(() => "<unreadable>");
    // Engine linear memory alongside the stage: a stall that plateaus at a
    // fixed MB figure is the wasm32 ceiling, not a slow network. flounder's
    // panic put a number on that ceiling (3.97 GiB in use), so a wedge
    // parked near ~4000 MB here is the same wall reached quietly.
    const wasmMB = () => page.evaluate(() => globalThis.tboxWasmMB?.() ?? -1).catch(() => -1);
    // #stage is the human label; #bar is the only thing that moves inside a
    // long stage (the app assigns .value, which never reflects to the
    // attribute, hence evaluate rather than getAttribute). A crashed page
    // makes this throw, which reads as "not advancing", which it isn't.
    const progress = () =>
      page
        .evaluate(() => {
          const b = document.getElementById("bar");
          const s = document.getElementById("stage");
          return `${s ? s.textContent : "?"}|${b ? `${b.value}/${b.max}` : "?"}`;
        })
        .then(async (sig) => {
          // Origin storage grows while layers, the EROFS image and the ISO are
          // written, yet the bar holds still for minutes inside those stages
          // (EROFS 7.6 min measured; the ISO stage never moves it). Count 64 MiB
          // of growth as progress so a slow healthy write is not called wedged.
          const grown = await page
            .evaluate(async () => Math.floor(((await navigator.storage.estimate()).usage || 0) / (64 * 1024 * 1024)))
            .catch(() => -1);
          return `${sig}|opfs=${grown}`;
        })
        .catch(() => "<unreadable>");

    // QualificationEvidence v1 (browser half): phase timings, resource
    // profile, and output identity for cold / unchanged-warm /
    // related-image runs. Boundaries use performance.now() around the existing
    // stage gates; peaks reuse the existing tboxWasmMB/tboxJsHeapMB
    // hooks; registry bytes reuse the layer-cache size counter. No new
    // engine instrumentation.
    const T0 = Date.now();
    const inspectStartedAt = performance.now();
    phases = { inspectMs: null, buildMs: null, saveMs: null };
    const peaks = { tboxWasmMB: -1, tboxJsHeapMB: -1 };
    const samplePeaks = async () => {
      const w = await wasmMB();
      const j = await page.evaluate(() => globalThis.tboxJsHeapMB?.() ?? -1).catch(() => -1);
      if (w > peaks.tboxWasmMB) peaks.tboxWasmMB = Math.round(w);
      if (j > peaks.tboxJsHeapMB) peaks.tboxJsHeapMB = Math.round(j);
    };
    const cacheSize = () =>
      page
        .evaluate(() => globalThis.tboxLayerCache?.size?.() ?? { layers: 0, bytes: 0 })
        .catch(() => ({ layers: 0, bytes: 0 }));
    const cacheBeforeP = cacheSize();

    // Heartbeat + watchdogs. The 30 s [stage] log is what proves after the
    // fact whether a phase was advancing or wedged; the rejection is what
    // stops a terminal failure from eating the whole per-phase budget.
    function watch(what, stallMs) {
      let cancel = () => {};
      let last = null;
      let moved = Date.now();
      let stopped = false;
      const promise = new Promise((_, reject) => {
        let ticks = 0;
        const stop = (err) => {
          clearInterval(tick);
          stopped = true;
          reject(err);
        };
        const tick = setInterval(async () => {
          const sig = await progress();
          if (++ticks % 6 === 0) {
          samplePeaks().catch(() => {});
            console.log(`[stage] ${await stageText()}  wasm=${Math.round(await wasmMB())} MB`);
          }
          if (death) return stop(new Error(`engine died during ${what}: ${death}`));
          if (what === "build" && buildFailedSignature(sig)) return stop(new Error(`build failed: stage is "${sig.split("|")[0]}"`));
          if (sig !== last) {
            last = sig;
            moved = Date.now();
          } else if (Date.now() - moved > stallMs) {
            const budget =
              stallMs >= 60_000
                ? `${Math.round(stallMs / 60_000)} min`
                : `${Math.round(stallMs / 1000)} s`;
            stop(
              new Error(
                `${what} wedged: no progress for ${budget} at ${sig}` +
                  ` (wasm=${Math.round(await wasmMB())} MB)`,
              ),
            );
          }
        }, 5_000);
        cancel = () => clearInterval(tick);
      });
      // Whichever side loses the race is never awaited.
      promise.catch(() => {});
      return { promise, cancel, stopped: () => stopped, progress: () => ({ sig: last, sinceMovedMs: Date.now() - moved }) };
    }

    // Both phases fail the same way and deserve the same evidence: the last
    // stage, the app's own log tail, and a screenshot. The first sweep only
    // instrumented inspect, so flounder:xfce's build-phase OOM surfaced as a
    // naked `waitForEvent: Timeout 1200000ms exceeded` with the panic that
    // caused it 19 minutes upstream in the log.
    const describe = async (what, e, note = "") => {
      const stage = await stageText();
      const logText = (await page.locator("#log").textContent().catch(() => "")) || "";
      await shot(page, `05-${what}-stalled-${slug(IMAGE)}.png`);
      return new Error(
        `${what} never completed for ${IMAGE}\n` +
          (note ? `  ${note}\n` : "") +
          `  last stage: ${stage}  (wasm=${Math.round(await wasmMB())} MB)\n` +
          (death ? `  engine died: ${death}\n` : "") +
          `  log tail:\n${logText.split("\n").slice(-40).join("\n")}\n\n${e.message}`,
      );
    };

    // The catalog gate answers in seconds. Without this race a refused target
    // burned the whole inspect stall watchdog (5.7 min measured) before the job
    // reported anything.
    class GateRefused extends Error {}
    const gateRefusal = page
      .waitForFunction(() => /^Browser build unavailable:/.test(document.getElementById("stage")?.textContent || ""), null, { timeout: budgets.inspectMs, polling: 500 })
      .then(async () => {
        const reason = parseGateRefusal(await stageText()) || "unparsed gate reason";
        const info = { image: IMAGE, platform: process.env.TBOX_E2E_PLATFORM || null, reason, diagnosticRequested: Boolean(diagnosticGrant) };
        await shot(page, `05-gated-${slug(IMAGE)}.png`);
        console.log(`::error title=Browser build gated::${info.image}: ${reason}`);
        if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${gateRefusalSummary(info)}\n`);
        throw new GateRefused(gateRefusalMessage(info));
      });
    gateRefusal.catch(() => {});
    const inspectWatch = watch("inspect", STALL_MS);
    try {
      await Promise.race([
        expect(page.locator("#build")).toBeEnabled({ timeout: budgets.inspectMs }),
        inspectWatch.promise,
        gateRefusal,
      ]);
    } catch (e) {
      if (e instanceof GateRefused) throw e;
      // Neither the watchdog nor a dead engine: the overall wait ran out. Say so,
      // and say how fresh the progress was, to tell slow from wedged. The 1 s
      // allows for clock differences between this process and Playwright's timer.
      const expired = !death && !inspectWatch.stopped() && performance.now() - inspectStartedAt >= budgets.inspectMs - 1_000;
      throw await describe("inspect", e, expired ? timeLimitNote({ what: "inspect", limitMs: budgets.inspectMs, ...inspectWatch.progress() }) : "");
    } finally {
      inspectWatch.cancel();
    }
    phases.inspectMs = performance.now() - inspectStartedAt;
    await samplePeaks();
    if (pairProtocol) {
      const request = await page.evaluate(() => globalThis.tboxGetBuildRequest());
      pairProtocol.requestSha256 = campaignValue("requestSha256", pairDigest(JSON.stringify(request)));
      pairProtocol.profile = pairDigest(path.join(process.env.TBOX_E2E_PROFILE_ROOT || process.env.HOME, "tmp", `pw-prof-${test.info().workerIndex}`));
      pairProtocol.storageBefore = await page.evaluate(() => navigator.storage.estimate());
      const session = await page.context().newCDPSession(page);
      try {
        const browser = await session.send("Browser.getVersion");
        campaignValue("browser", { product: browser.product, userAgent: browser.userAgent });
      } finally { await session.detach(); }
    }

    activePhase = "build"; phaseStartedAt = performance.now();
    const buildWatch = watch("build", BUILD_STALL_MS);
    let dl;
    let buildIdentity;
    try {
      const download = page.waitForEvent("download", { timeout: budgets.buildMs });
      const buildClickedAt = performance.now();
      await page.locator("#build").click();
    await page.locator("#review-create").click();
      buildIdentity = await buildOperationIdentity(page);
      await shot(page, "05-building.png");
      dl = await Promise.race([download, buildWatch.promise]);
      phases.buildMs = performance.now() - buildClickedAt;
      await samplePeaks();
    } catch (e) {
      throw await describe("build", e);
    } finally {
      buildWatch.cancel();
    }
    const out = process.env.TBOX_E2E_ISO_OUT || path.join(SHOTS, "..", "iso-builder-e2e-output.iso");
    activePhase = "save"; phaseStartedAt = performance.now();
    if (process.env.TBOX_E2E_PAIR && !fs.existsSync(out)) ownedOutput = out;
    console.log("saving iso to:", out, "(env override:", process.env.TBOX_E2E_ISO_OUT || "none", ")");
    const saveStartedAt = performance.now();
    await dl.saveAs(out);
    console.log("saved:", out, fs.statSync(out).size, "bytes");
    // Playwright reclaims download artifacts at context close — even the
    // saveAs copy has been observed vanishing on CI. Duplicate to a path
    // wholly outside playwright's purview before the test ends.
    if (process.env.TBOX_E2E_ISO_COPY) {
      // A hard link is a second name for the same bytes, so it survives
      // Playwright unlinking `out`, and costs no disk. A full copy of a 16-25 GB
      // ISO ran guppy:gnome out of space on a hosted runner (runs 43356259675 and
      // 43368149419: ENOSPC at this line) beside Playwright's download artifact
      // and `out`. Copy only across filesystems or where links are refused.
      fs.rmSync(process.env.TBOX_E2E_ISO_COPY, { force: true });
      try {
        fs.linkSync(out, process.env.TBOX_E2E_ISO_COPY);
      } catch (e) {
        if (!["EXDEV", "EPERM", "ENOTSUP"].includes(e.code)) throw e;
        fs.copyFileSync(out, process.env.TBOX_E2E_ISO_COPY);
      }
      console.log("copied to:", process.env.TBOX_E2E_ISO_COPY, fs.statSync(process.env.TBOX_E2E_ISO_COPY).size, "bytes");
    }
    phases.saveMs = performance.now() - saveStartedAt;
    await samplePeaks();
    activePhase = "media-integrity"; phaseStartedAt = performance.now();
    const size = fs.statSync(out).size;
    expect(size).toBeGreaterThan(100 * 1024 * 1024);
    // ISO9660 PVD signature at sector 16.
    const fd = fs.openSync(out, "r");
    const buf = Buffer.alloc(6);
    fs.readSync(fd, buf, 0, 6, 16 * 2048);
    fs.closeSync(fd);
    expect(buf.toString("latin1", 1, 6)).toBe("CD001");
    await expect(page.locator("#stage")).toContainText(/ISO saved|download started/, { timeout: 120_000 });
    const buildResult = await completedBuildResult(page, buildIdentity);
    const wallMs = performance.now() - wallStartedAt;
    const transfers = await registry.summary();
    registry.stop();
    console.log(`registry transfers: ${transfers.completeLayerBlobs} complete layer blob(s), ${transfers.completeLayerBytes} bytes; ` +
      `${transfers.blobRequests} blob request(s), ${transfers.blobBytes} bytes total; wall ${Math.round(wallMs)} ms`);
    await shot(page, "06-done.png");
    // Browser half of QualificationEvidence v1. The guest half (LUKS
    // install + reboot) is appended by the CI step running iso-e2e.sh;
    // both halves share target identity + digests below.
    const cacheAfter = await cacheSize();
    const cacheBefore = await cacheBeforeP;
    const storage = await page
      .evaluate(() => (navigator.storage?.estimate ? navigator.storage.estimate() : {}))
      .catch(() => ({}));
    const userAgent = await page.evaluate(() => navigator.userAgent).catch(() => "unknown");
    const imgShort = IMAGE.replace(/^.*\//, "");
    const evPlatform = process.env.TBOX_E2E_PLATFORM || null;
    const catalogEntry =
      CATALOG.targets.find((t) =>
        evPlatform ? t.targetKey === `${imgShort}:${evPlatform}` : t.targetKey && t.targetKey.startsWith(`${imgShort}:`),
      ) || null;
    // Read what the app itself displayed, not what the spec requested.
    let diagnostic = null;
    if (diagnosticGrant) {
      const badge = ((await page.locator(".badge.status").first().textContent().catch(() => "")) || "").trim();
      expect(badge, "app must label the build as diagnostic-unqualified").toContain("diagnostic-unqualified");
      expect(badge).not.toMatch(/(^|\s)qualified/);
      const reason = /\(([^)]+)\)/.exec(badge)?.[1];
      expect(reason, "gate reason shown by the app").toBeTruthy();
      diagnostic = { image: IMAGE, platform: evPlatform, gateReason: reason, catalogPins: diagnosticPins };
    }
    let observed = null;
    if (strictObserved) {
      const badge = ((await page.locator(".badge.status").first().textContent().catch(() => "")) || "").trim();
      expect(badge, "app must label the retained strict-observed build as not-assessed").toContain("not-assessed");
      expect(await page.evaluate(() => globalThis.tboxGetBuildRequest().qualificationId)).toBeUndefined();
      observed = { label: "observed, not assessed", image: IMAGE, platform: evPlatform, catalogPins: diagnosticPins };
    }
    const evidence = {
      schemaVersion: 1,
      kind: "qualification-evidence",
      ...(diagnostic ? { qualification: "diagnostic-unqualified", diagnosticUnqualified: { label: "diagnostic, unqualified build", ...diagnostic } } : {}),
      ...(observed ? { qualification: "not-assessed", strictObserved: observed } : {}),
      half: "browser",
      browser: { name: "chromium", userAgent },
      target: {
        image: IMAGE,
        slug: slug(IMAGE),
        platform: evPlatform,
        digest: diagnosticPins?.after?.platformManifestDigest || (catalogEntry && catalogEntry.facts.digest) || null,
        layerCount: diagnosticPins ? null : (catalogEntry && catalogEntry.facts.layerCount) || null,
        compressedBytes: diagnosticPins ? null : (catalogEntry && catalogEntry.facts.compressedSize) || null,
      },
      run: {
        cacheMode: process.env.TBOX_E2E_CACHE_MODE || "unknown",
        sample: Number(process.env.TBOX_E2E_SAMPLE || 1),
        pair: process.env.TBOX_E2E_PAIR ? Number(process.env.TBOX_E2E_PAIR) : null,
        startedAt: new Date(T0).toISOString(),
      },
      phasesMs: { inspect: phases.inspectMs, build: phases.buildMs, save: phases.saveMs, wall: wallMs },
      registryTransfers: transfers,
      ...(pairProtocol ? { pairProtocol } : {}),
      resources: {
        peakTboxWasmMB: peaks.tboxWasmMB,
        peakTboxJsHeapMB: peaks.tboxJsHeapMB,
        cacheLayersBefore: cacheBefore.layers || 0,
        cacheBytesBefore: cacheBefore.bytes || 0,
        cacheLayersAfter: cacheAfter.layers || 0,
        cacheBytesAfter: cacheAfter.bytes || 0,
        opfsQuota: storage.quota ?? null,
        opfsUsage: storage.usage ?? null,
        isoBytes: size,
      },
    };
    const evPath =
      process.env.TBOX_E2E_EVIDENCE ||
      path.join(SHOTS, "..", "test-results", `qual-evidence-${slug(IMAGE)}-s${evidence.run.sample}.json`);
    fs.mkdirSync(path.dirname(evPath), { recursive: true });
    fs.writeFileSync(evPath, `${JSON.stringify(evidence, null, 2)}\n`);
    console.log("wrote browser evidence:", evPath);
    // Join operation-local observations only to the saved ISO, actually loaded
    // frontend responses and native WASM instantiation. Neither record is
    // authenticated provenance or qualification evidence.
    const wasm = await loadedWasmMeasurement(page);
    const iso = await hashSavedIso(out, size);
    if (process.env.TBOX_E2E_ISO_COPY) {
      const retained = await hashSavedIso(process.env.TBOX_E2E_ISO_COPY, size);
      expect(retained).toEqual(iso);
    }
    const session = await page.context().newCDPSession(page);
    let browserVersion;
    try { browserVersion = await session.send("Browser.getVersion"); }
    finally { await session.detach(); }
    expect(await completedBuildResult(page, buildIdentity)).toEqual(buildResult);
    const measurements = diagnosticRecord({
      iso, wasm, browser: browserVersion, buildResult, diagnostic,
      phasesMs: { inspect: phases.inspectMs, build: phases.buildMs, save: phases.saveMs },
    });
    const measurementPath = path.join(path.dirname(evPath), `build-measurements-${path.basename(evPath)}`);
    fs.writeFileSync(measurementPath, `${JSON.stringify(measurements, null, 2)}\n`);
    if (pairProtocol) {
      campaignValue("browser", measurements.browser);
      campaignValue("loadedWasm", measurements.loadedWasm);
      campaignValue("observedInputs", measurements.engineBuildResult?.observedInputs);
      expect(measurements.engineBuildResult?.observedInputs?.overlay?.baseAnnotationMatched).toBe(true);
    }
    console.log("wrote diagnostic measurements:", measurementPath);
    const inputs = await completedInputMeasurements(page, buildIdentity);
    const frontendResponses = await frontend.summary();
    const executingSource = await finalizeExecutingSource(executingSourceBefore);
    expect(await completedBuildResult(page, buildIdentity)).toEqual(buildResult);
    const observedInputs = browserObservedInputRecord({
      iso, wasm, browser: browserVersion, buildResult, identity: buildIdentity,
      inputs, frontend: frontendResponses, executingSource,
    });
    const observationPath = path.join(path.dirname(evPath), `browser-observed-input-${path.basename(evPath)}`);
    fs.writeFileSync(observationPath, `${JSON.stringify(observedInputs, null, 2)}\n`);
    console.log("wrote incomplete browser observations:", observationPath);
    fs.unlinkSync(out);
    // Pair protocol (PAIR=true): the cold build must show the observer sees
    // layer downloads at all, and the warm build, same profile and inputs,
    // must fetch none. Evidence is written first so a failure keeps it.
    if (process.env.TBOX_E2E_PAIR) {
      const mode = evidence.run.cacheMode;
      expect(transfers.observer.errors, "manifest observer must not lose input identities").toEqual([]);
      expect(transfers.inFlightBlobRequests, "unfinished blobs cannot prove zero transfers").toBe(0);
      expect(transfers.unknownSizeRequests, "missing byte observations cannot prove zero transfers").toBe(0);
      const observed = JSON.stringify(transfers.completeLayers, null, 2);
      if (mode === "cold") {
        expect(transfers.completeLayerBlobs, "cold pair sample must observe complete layer downloads").toBeGreaterThan(0);
      } else {
        expect(mode, "pair samples are cold or warm").toBe("warm");
        expect(transfers.completeLayerBlobs, `warm pair sample fetched complete layer blobs:\n${observed}`).toBe(0);
      }
    }
    } catch (error) {
      if (process.env.TBOX_E2E_PAIR) {
        const evPath = process.env.TBOX_E2E_EVIDENCE ||
          path.join(SHOTS, "..", "test-results", `qual-evidence-${slug(IMAGE)}-s${process.env.TBOX_E2E_SAMPLE || 1}.json`);
        const failure = {
          schemaVersion: 1, kind: "failed-browser-build-measurements", qualification: "not-assessed",
          target: { image: IMAGE, platform: process.env.TBOX_E2E_PLATFORM || null },
          run: { sample: Number(process.env.TBOX_E2E_SAMPLE || 1), pair: Number(process.env.TBOX_E2E_PAIR),
            cacheMode: process.env.TBOX_E2E_CACHE_MODE || "unknown", outcome: "failed" },
          phase: activePhase, phaseElapsedMs: performance.now() - phaseStartedAt,
          elapsedMs: performance.now() - attemptStartedAt, phasesMs: phases,
          error: { name: error.name, message: String(error.message).slice(0, 4096) },
          pairProtocol, registryTransfers: null, outputIntegrity: "not-established",
        };
        try {
          failure.registryTransfers = registry ? registry.snapshot() : null;
          if (!registry) failure.observationUnavailable = "preflight failed before observer installation";
          const state = process.env.TBOX_E2E_PAIR_STATE;
          failure.fixedIdentity = state && fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, "utf8")) : null;
          fs.mkdirSync(path.dirname(evPath), { recursive: true });
          fs.writeFileSync(path.join(path.dirname(evPath), `failed-build-${path.basename(evPath)}`),
            JSON.stringify(failure, null, 2) + "\n");
        } catch (receiptError) { console.error("failed to preserve failed-sample evidence:", receiptError); }
      }
      throw error;
    } finally {
      registry?.stop();
      frontend?.stop();
      if (ownedOutput) {
        try { fs.rmSync(ownedOutput, { force: true }); }
        catch (cleanupError) { console.error("failed to remove this pair's output:", cleanupError); }
      }
    }
  });
});
