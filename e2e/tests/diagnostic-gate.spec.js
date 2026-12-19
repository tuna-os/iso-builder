// The @full spec may build a catalog-unqualified target only through an
// explicit, named, test-only grant. These tests run the real app and the real
// spec helpers; none of them builds an ISO.

const { test, expect } = require("./fixtures");
const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");
const { diagnosticRecord } = require("./build-measurements");
const {
  diagnosticGrantFromEnv, installDiagnosticGrant, strictObservedGrantFromEnv, installStrictObservedGrant, resolveLiveDigests, resolveLiveOverlayPins, catalogEntryFor, pageImageFor, refreshDiagnosticSnapshot, parseGateRefusal, gateRefusalMessage, gateRefusalSummary, staleOverlaySummary,
} = require("./diagnostic-gate");
const { unqualifiedSkipjackCatalog } = require("./unqualified-catalog-fixture");

const ROOT = path.resolve(__dirname, "../..");
const IMAGE = "tuna-os/skipjack:gnome";
const PLATFORM = "linux/amd64";
const PRESET = "/?variant=skipjack&flavor=gnome&platform=linux%2Famd64";

async function inspectPreset(page) {
  await page.getByText("Use a custom container image").click();
  await page.locator("#introspect").click();
}

const grant = (over = {}) => ({ kind: "diagnostic-unqualified", image: IMAGE, platform: PLATFORM, ...over });
async function withGrant(page, g) { await page.addInitScript(installDiagnosticGrant, g); }

test.describe("catalog gate with the diagnostic grant", () => {
  test.beforeEach(async ({ page }) => { await unqualifiedSkipjackCatalog(page); });

  test("without a grant the gate still refuses an unqualified target", async ({ page }) => {
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator(".badge.status")).toContainText("unqualified");
    await expect(page.locator(".badge.status")).not.toContainText("diagnostic");
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator("#stage")).toContainText("Browser build unavailable");
    await expect(page.locator("#fallbackcard")).toBeVisible();
    const request = JSON.parse(await page.locator("#fallbackjson").textContent());
    expect(request.qualificationId).toBeUndefined();
  });

  test("the grant for the named image and platform unlocks only a labelled diagnostic build", async ({ page }) => {
    await withGrant(page, grant());
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeEnabled();
    const badge = page.locator(".badge.status");
    await expect(badge).toContainText("diagnostic-unqualified");
    await expect(badge).toContainText("no-qualification-receipt");
    await expect(page.locator("#stage")).toContainText("diagnostic, unqualified build");
    await expect(page.locator("#log")).toContainText("DIAGNOSTIC, UNQUALIFIED BUILD");
    // Never reported as the qualified state.
    await expect(page.locator("#stage")).not.toContainText(/^Image inspected — ready to build\.$/);
  });

  for (const [name, g] of [
    ["another image", grant({ image: "tuna-os/yellowfin:gnome" })],
    ["the same image on another platform", grant({ platform: "linux/arm64" })],
    ["a different kind", grant({ kind: "qualified" })],
    ["an empty image", grant({ image: "" })],
  ]) {
    test(`a grant naming ${name} does not unlock the target`, async ({ page }) => {
      await withGrant(page, g);
      await page.goto(PRESET);
      await inspectPreset(page);
      await expect(page.locator("#build")).toBeDisabled();
      await expect(page.locator(".badge.status")).not.toContainText("diagnostic");
      await expect(page.locator("#stage")).toContainText("Browser build unavailable");
    });
  }

  test("URL parameters, storage and look-alike globals cannot unlock the gate", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("__TBOX_DIAGNOSTIC_UNQUALIFIED__", JSON.stringify({ kind: "diagnostic-unqualified", image: "tuna-os/skipjack:gnome" }));
      sessionStorage.setItem("DIAGNOSTIC_ALLOW_UNQUALIFIED", "1");
      globalThis.DIAGNOSTIC_ALLOW_UNQUALIFIED = "1";
      globalThis.DIAGNOSTIC_TARGET = "tuna-os/skipjack:gnome";
      globalThis.__TBOX_E2E__ = true;
    });
    await page.goto(`${PRESET}&diagnosticUnqualified=1&DIAGNOSTIC_ALLOW_UNQUALIFIED=1&DIAGNOSTIC_TARGET=${encodeURIComponent(IMAGE)}`);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator(".badge.status")).not.toContainText("diagnostic");
  });

  test("the grant is a frozen, non-writable page global", async ({ page }) => {
    await withGrant(page, grant());
    await page.goto(PRESET);
    const result = await page.evaluate(() => {
      const d = Object.getOwnPropertyDescriptor(globalThis, "__TBOX_DIAGNOSTIC_UNQUALIFIED__");
      return { writable: d.writable, configurable: d.configurable, frozen: Object.isFrozen(d.value) };
    });
    expect(result).toEqual({ writable: false, configurable: false, frozen: true });
  });

  test("the refused-stage text parses to the gate reason the job summary reports", async ({ page }) => {
    await page.goto(PRESET);
    await inspectPreset(page);
    // Inspection is asynchronous: wait for the refusal before reading the stage.
    await expect(page.locator("#stage")).toContainText("Browser build unavailable");
    const stage = await page.locator("#stage").textContent();
    const reason = parseGateRefusal(stage);
    expect(reason).toBe("unqualified (no-qualification-receipt)");
    const info = { image: IMAGE, platform: PLATFORM, reason, diagnosticRequested: false };
    expect(gateRefusalSummary(info)).toContain("no-qualification-receipt");
    expect(gateRefusalMessage(info)).toContain("diagnostic override was NOT requested");
    expect(gateRefusalMessage({ ...info, diagnosticRequested: true })).toContain("requested but the app still refused");
    expect(parseGateRefusal("Image inspected — ready to build.")).toBeNull();
  });
});

test.describe("spec-side grant resolution", () => {
  const base = { TBOX_E2E_FULL: "1" };
  const want = { image: IMAGE, platform: PLATFORM };

  test("is off unless explicitly requested", () => {
    expect(diagnosticGrantFromEnv({ ...base }, want)).toBeNull();
    expect(diagnosticGrantFromEnv({ ...base, DIAGNOSTIC_TARGET: IMAGE }, want)).toBeNull();
    expect(diagnosticGrantFromEnv({ ...base, DIAGNOSTIC_ALLOW_UNQUALIFIED: "" }, want)).toBeNull();
  });

  test("grants exactly the named image and platform", () => {
    expect(diagnosticGrantFromEnv({ ...base, DIAGNOSTIC_ALLOW_UNQUALIFIED: "1", DIAGNOSTIC_TARGET: IMAGE }, want))
      .toEqual({ kind: "diagnostic-unqualified", image: IMAGE, platform: PLATFORM });
  });

  for (const [name, env] of [
    ["an unnamed target", { DIAGNOSTIC_ALLOW_UNQUALIFIED: "1" }],
    ["a different named target", { DIAGNOSTIC_ALLOW_UNQUALIFIED: "1", DIAGNOSTIC_TARGET: "tuna-os/yellowfin:gnome" }],
    ["a truthy non-1 value", { DIAGNOSTIC_ALLOW_UNQUALIFIED: "true", DIAGNOSTIC_TARGET: IMAGE }],
    ["a non-@full run", { DIAGNOSTIC_ALLOW_UNQUALIFIED: "1", DIAGNOSTIC_TARGET: IMAGE, TBOX_E2E_FULL: "" }],
  ]) {
    test(`refuses ${name}`, () => {
      expect(() => diagnosticGrantFromEnv({ ...base, ...env }, want)).toThrow(/DIAGNOSTIC/);
    });
  }
});

test.describe("bounded strict-observed admission", () => {
  test.beforeEach(async ({ page }) => { await unqualifiedSkipjackCatalog(page); });

  const env = {
    TBOX_E2E_STRICT_OBSERVED: "1", TBOX_E2E_FULL: "1",
    STRICT_ROUNDTRIP_TEST: "true", STRICT_INSTALL_MODE: "plain",
    DIAGNOSTIC_UNQUALIFIED: "false", RETAIN_ISO_ARTIFACT: "true",
    ONLY: "skipjack-gnome", BENCHMARK: "false", PAIR: "false",
  };
  const want = { image: IMAGE, platform: PLATFORM };
  const observedGrant = () => strictObservedGrantFromEnv(env, want);

  test("requires every bounded producer input and an exact target", () => {
    expect(strictObservedGrantFromEnv({}, want)).toBeNull();
    expect(observedGrant()).toEqual({ kind: "strict-observed", ...want,
      installMode: "plain", route: "retained-iso-roundtrip" });
    for (const key of Object.keys(env)) {
      expect(() => strictObservedGrantFromEnv({ ...env, [key]: "wrong" }, want), key).toThrow(/TBOX_E2E_STRICT_OBSERVED/);
    }
    for (const other of [{ image: "tuna-os/yellowfin:gnome", platform: PLATFORM }, { image: IMAGE, platform: "linux/amd64/v2" }]) {
      expect(() => strictObservedGrantFromEnv(env, other)).toThrow(/retained Skipjack GNOME/);
    }
    expect(() => strictObservedGrantFromEnv({ ...env, DIAGNOSTIC_ALLOW_UNQUALIFIED: "1" }, want)).toThrow(/no diagnostic/);
  });

  test("both mode admits only the one named TunaOS linux/amd64 cell", () => {
    const both = { ...env, STRICT_INSTALL_MODE: "both" };
    expect(strictObservedGrantFromEnv(both, want)).toEqual({ kind: "strict-observed", ...want,
      installMode: "both", route: "retained-iso-roundtrip" });
    const bonito = { image: "tuna-os/bonito:kde", platform: PLATFORM };
    expect(strictObservedGrantFromEnv({ ...both, ONLY: "bonito-kde" }, bonito)).toEqual({
      kind: "strict-observed", ...bonito, installMode: "both", route: "retained-iso-roundtrip" });
    for (const [over, target] of [
      [{ ONLY: "skipjack-gnome" }, bonito],
      [{ ONLY: "bonito-kde,skipjack-gnome" }, bonito],
      [{ ONLY: "yellowfin-gnome" }, { image: "tuna-os/yellowfin:gnome", platform: "linux/amd64/v2" }],
      [{ ONLY: "bluefin-dakota" }, { image: "projectbluefin/dakota:stable", platform: PLATFORM }],
      [{ DIAGNOSTIC_UNQUALIFIED: "true" }, want],
      [{ DIAGNOSTIC_ALLOW_UNQUALIFIED: "1" }, want],
      [{ STRICT_INSTALL_MODE: "luks" }, want],
    ]) {
      expect(() => strictObservedGrantFromEnv({ ...both, ...over }, target), JSON.stringify(over)).toThrow(/TBOX_E2E_STRICT_OBSERVED/);
    }
  });

  test("both mode admits the shorter slug editions.json declares for that ref only", () => {
    const both = { ...env, STRICT_INSTALL_MODE: "both" };
    const hwe = { image: "tuna-os/bonito-rawhide:gnome-hwe", platform: PLATFORM };
    const editions = [
      { ref: "bonito-rawhide:gnome-hwe", slug: "bonito-rawhide-hwe" },
      { ref: "bonito:kde", slug: "bonito-kde" },
    ];
    expect(strictObservedGrantFromEnv({ ...both, ONLY: "bonito-rawhide-hwe" }, hwe, editions)).toEqual({
      kind: "strict-observed", ...hwe, installMode: "both", route: "retained-iso-roundtrip" });
    expect(strictObservedGrantFromEnv({ ...both, ONLY: "bonito-rawhide-gnome-hwe" }, hwe, editions).image).toBe(hwe.image);
    // The repo's own list declares it, so the default lookup admits it too.
    expect(strictObservedGrantFromEnv({ ...both, ONLY: "bonito-rawhide-hwe" }, hwe).image).toBe(hwe.image);
    for (const [only, target] of [
      ["bonito-kde", hwe],
      ["bonito-rawhide-hwe", { image: "tuna-os/bonito:kde", platform: PLATFORM }],
      ["bonito-rawhide-hwe", { image: "tuna-os/bonito-rawhide:gnome", platform: PLATFORM }],
    ]) {
      expect(() => strictObservedGrantFromEnv({ ...both, ONLY: only }, target, editions), only).toThrow(/TBOX_E2E_STRICT_OBSERVED/);
    }
    expect(() => strictObservedGrantFromEnv({ ...env, ONLY: "bonito-rawhide-hwe" }, hwe, editions)).toThrow(/TBOX_E2E_STRICT_OBSERVED/);
  });

  test("real app admits a both-mode observation as not-assessed", async ({ page }) => {
    await page.addInitScript(installStrictObservedGrant, { ...observedGrant(), installMode: "both" });
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeEnabled();
    await expect(page.locator(".badge.status")).toContainText("not-assessed");
    expect(await page.evaluate(() => globalThis.tboxGetBuildRequest().qualificationId)).toBeUndefined();
  });

  test("real app admits the retained plain observation without qualification or diagnostic labels", async ({ page }) => {
    await page.addInitScript(installStrictObservedGrant, observedGrant());
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeEnabled();
    await expect(page.locator(".badge.status")).toContainText("not-assessed");
    await expect(page.locator("#stage")).toContainText("observed, not assessed");
    const result = await page.evaluate(() => ({
      request: globalThis.tboxGetBuildRequest(),
      grant: Object.getOwnPropertyDescriptor(globalThis, "__TBOX_STRICT_OBSERVED__"),
      catalogQualification: globalThis.tboxCurrentOperation.catalogEntry.qualification.status,
    }));
    expect(result.request.qualificationId).toBeUndefined();
    expect(result.catalogQualification).toBe("unqualified");
    expect(result.grant.writable).toBe(false);
    expect(result.grant.configurable).toBe(false);
  });

  test("observing an already-qualified fixture still omits qualificationId after request synchronization", async ({ page }) => {
    await require("./qualified-catalog-fixture").qualifiedCatalogFixture(page);
    await page.addInitScript(installStrictObservedGrant, observedGrant());
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeEnabled();
    await expect(page.locator(".badge.status")).toContainText("not-assessed");
    expect(await page.evaluate(() => globalThis.tboxGetBuildRequest().qualificationId)).toBeUndefined();
    expect(await page.evaluate(() => globalThis.tboxCurrentOperation.catalogEntry.qualification.status)).toBe("qualified");
  });

  for (const [name, change] of [
    ["another image", { image: "tuna-os/yellowfin:gnome" }],
    ["another platform", { platform: "linux/amd64/v2" }],
    ["another mode", { installMode: "luks" }],
    ["both mode on another platform", { installMode: "both", platform: "linux/amd64/v2" }],
    ["both mode for a non-TunaOS image", { installMode: "both", image: "projectbluefin/dakota:stable" }],
    ["another route", { route: "normal" }],
    ["another kind", { kind: "qualified" }],
  ]) {
    test(`real app refuses strict grant for ${name}`, async ({ page }) => {
      await page.addInitScript(installStrictObservedGrant, { ...observedGrant(), ...change });
      await page.goto(PRESET);
      await inspectPreset(page);
      await expect(page.locator("#build")).toBeDisabled();
      await expect(page.locator("#stage")).toContainText("Browser build unavailable");
    });
  }

  test("conflicting grants fail closed instead of choosing a label", async ({ page }) => {
    await page.addInitScript(installStrictObservedGrant, observedGrant());
    await withGrant(page, grant());
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator(".badge.status")).toContainText("unqualified");
  });

  test("strict observation cannot bypass the browser storage guard", async ({ page }) => {
    await page.addInitScript(installStrictObservedGrant, observedGrant());
    await page.addInitScript(() => {
      Object.defineProperty(navigator.storage, "estimate", { value: async () => ({ quota: 1024, usage: 0 }) });
    });
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator("#stage")).toContainText("insufficient browser storage");
  });

  test("strict observation cannot make an unavailable target executable", async ({ page }) => {
    const catalog = structuredClone(require("../../app/public/catalog-snapshot.json"));
    catalog.targets.find((entry) => entry.targetKey === "skipjack:gnome:linux/amd64").availability.available = false;
    await page.route("**/catalog-snapshot.json", (route) => route.fulfill({ json: catalog }));
    await page.addInitScript(installStrictObservedGrant, observedGrant());
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator("#stage")).toContainText("Browser build unavailable");
  });

  test("URL and storage cannot install an observed grant", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("__TBOX_STRICT_OBSERVED__", JSON.stringify({ kind: "strict-observed" }));
      globalThis.TBOX_E2E_STRICT_OBSERVED = "1";
    });
    await page.goto(`${PRESET}&TBOX_E2E_STRICT_OBSERVED=1&strictObserved=true`);
    await inspectPreset(page);
    await expect(page.locator("#build")).toBeDisabled();
    await expect(page.locator("#stage")).toContainText("Browser build unavailable");
  });
});

test.describe("diagnostic pin refresh", () => {
  const CATALOG = require("../../app/public/catalog-snapshot.json");
  const h = (c) => `sha256:${c.repeat(64)}`;
  // Fake registry transport: same wire protocol as GHCR, no network.
  function fakeRegistry({ perPlatform = 1, bad = null, overlayBase = h("a"), overlayStatus = 0 } = {}) {
    const index = { manifests: [
      { digest: h("a"), platform: { os: "linux", architecture: "amd64" } },
      { digest: h("b"), platform: { os: "linux", architecture: "amd64", variant: "v2" } },
      ...Array.from({ length: perPlatform - 1 }, () => ({ digest: h("e"), platform: { os: "linux", architecture: "amd64" } })),
    ] };
    // live-overlay:skipjack-gnome, shaped like tunaOS live-overlay.yml's
    // published index: the base binding is the descriptor annotation.
    const overlayIndex = { manifests: [
      { digest: h("f"), platform: { os: "linux", architecture: "amd64" },
        annotations: overlayBase === null ? {} : { "org.tunaos.live-overlay.base-digest": overlayBase } },
    ] };
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push(url);
      const json = (body, digest) => ({ ok: true, status: 200, json: async () => body, headers: { get: (k) => (k.toLowerCase() === "docker-content-digest" ? digest : null) } });
      if (url.startsWith("https://ghcr.io/token")) return json({ token: "t" });
      expect(init.headers.Authorization).toBe("Bearer t");
      if (url.endsWith("/manifests/gnome")) return json(index, bad ?? h("1"));
      if (overlayStatus && url.includes("/live-overlay/manifests/")) return { ok: false, status: overlayStatus };
      if (url.endsWith("/live-overlay/manifests/skipjack-gnome")) return json(overlayIndex, h("2"));
      if (url.endsWith(`/manifests/${h("a")}`)) return json({ config: { digest: h("c") } }, h("a"));
      if (url.endsWith(`/manifests/${h("b")}`)) return json({ config: { digest: h("d") } }, h("b"));
      if (url.endsWith(`/manifests/${h("f")}`)) return json({ config: { digest: h("9") } }, h("f"));
      return { ok: false, status: 404 };
    };
    return { fetchImpl, calls };
  }

  test("resolves index, platform manifest and config digests for the exact platform", async () => {
    const { fetchImpl, calls } = fakeRegistry();
    const args = { repository: "ghcr.io/tuna-os/skipjack", tag: "gnome", fetchImpl };
    expect(await resolveLiveDigests({ ...args, platform: "linux/amd64" }))
      .toEqual({ indexDigest: h("1"), platformManifestDigest: h("a"), configDigest: h("c") });
    expect(await resolveLiveDigests({ ...args, platform: "linux/amd64/v2" }))
      .toEqual({ indexDigest: h("1"), platformManifestDigest: h("b"), configDigest: h("d") });
    expect(calls[0]).toContain("scope=repository:tuna-os/skipjack:pull");
  });

  test("refuses ambiguous, missing or malformed registry answers", async () => {
    const base = { repository: "ghcr.io/tuna-os/skipjack", tag: "gnome", platform: "linux/amd64" };
    await expect(resolveLiveDigests({ ...base, fetchImpl: fakeRegistry({ perPlatform: 2 }).fetchImpl })).rejects.toThrow(/exactly one/);
    await expect(resolveLiveDigests({ ...base, platform: "linux/arm64", fetchImpl: fakeRegistry().fetchImpl })).rejects.toThrow(/exactly one/);
    await expect(resolveLiveDigests({ ...base, fetchImpl: fakeRegistry({ bad: "nope" }).fetchImpl })).rejects.toThrow(/malformed digest/);
    await expect(resolveLiveDigests({ ...base, platform: "linux/amd64/v3", fetchImpl: fakeRegistry().fetchImpl })).rejects.toThrow(/exactly one/);
    const duplicateVariant = fakeRegistry().fetchImpl;
    const ambiguousVariant = async (url, init) => {
      const response = await duplicateVariant(url, init);
      if (!url.endsWith("/manifests/gnome")) return response;
      const body = await response.json();
      body.manifests.push({ ...body.manifests[1] });
      return { ...response, json: async () => body };
    };
    await expect(resolveLiveDigests({ ...base, platform: "linux/amd64/v2", fetchImpl: ambiguousVariant })).rejects.toThrow(/exactly one.*found 2/);
    await expect(resolveLiveDigests({ ...base, repository: "docker.io/x/y", fetchImpl: fakeRegistry().fetchImpl })).rejects.toThrow(/cannot resolve/);
  });

  test("resolves a published live overlay and the base it is bound to", async () => {
    const args = { variant: "skipjack", flavor: "gnome", platform: "linux/amd64" };
    const { fetchImpl, calls } = fakeRegistry();
    expect(await resolveLiveOverlayPins({ ...args, fetchImpl }))
      .toEqual({ liveOverlayDigest: h("f"), liveOverlayBaseDigest: h("a") });
    expect(calls[0]).toContain("scope=repository:tuna-os/live-overlay:pull");
    for (const overlayBase of [null, "nope"]) {
      await expect(resolveLiveOverlayPins({ ...args, fetchImpl: fakeRegistry({ overlayBase }).fetchImpl }))
        .rejects.toThrow(/carries no org\.tunaos\.live-overlay\.base-digest digest/);
    }
  });

  test("no published overlay resolves to null; other registry errors throw", async () => {
    const args = { variant: "skipjack", flavor: "gnome", platform: "linux/amd64" };
    expect(await resolveLiveOverlayPins({ ...args, fetchImpl: fakeRegistry({ overlayStatus: 404 }).fetchImpl })).toBeNull();
    expect(await resolveLiveOverlayPins({ ...args, platform: "linux/arm64", fetchImpl: fakeRegistry().fetchImpl })).toBeNull();
    await expect(resolveLiveOverlayPins({ ...args, fetchImpl: fakeRegistry({ overlayStatus: 500 }).fetchImpl })).rejects.toThrow(/failed: 500/);
    const noToken = async () => ({ ok: false, status: 403 });
    await expect(resolveLiveOverlayPins({ ...args, fetchImpl: noToken })).rejects.toThrow(/token request failed: 403/);
  });

  test("an unpinned target: no overlay refreshes, stale overlay throws, fresh overlay is pinned", () => {
    const entry = CATALOG.targets.find((t) => !t.resolvedInputs.liveOverlayDigest && !t.resolvedInputs.liveOverlayBaseDigest);
    const live = { indexDigest: h("1"), platformManifestDigest: h("a"), configDigest: h("c") };
    expect(() => refreshDiagnosticSnapshot(CATALOG, entry.targetKey, live, null)).not.toThrow();
    let err;
    try { refreshDiagnosticSnapshot(CATALOG, entry.targetKey, live, { liveOverlayDigest: h("f"), liveOverlayBaseDigest: h("9") }); } catch (e) { err = e; }
    expect(err.message).toMatch(/the overlay is stale; republish it \(tunaOS live-overlay\.yml\)/);
    expect(staleOverlaySummary(err.staleOverlay)).toContain(h("9"));
    expect(staleOverlaySummary(err.staleOverlay)).toContain(h("a"));
    const fresh = { liveOverlayDigest: h("f"), liveOverlayBaseDigest: h("a") };
    const { doc, record } = refreshDiagnosticSnapshot(CATALOG, entry.targetKey, live, fresh);
    expect(doc.targets.find((t) => t.targetKey === entry.targetKey).resolvedInputs).toMatchObject(fresh);
    expect(record.after).toMatchObject(fresh);
  });

  test("replaces only the named target's pins and never touches qualification", () => {
    const entry = catalogEntryFor(CATALOG, "tuna-os/skipjack:gnome", "linux/amd64");
    expect(entry.targetKey).toBe("skipjack:gnome:linux/amd64");
    const live = { indexDigest: h("1"), platformManifestDigest: h("a"), configDigest: h("c") };
    const overlay = { liveOverlayDigest: h("f"), liveOverlayBaseDigest: h("a") };
    const { doc, record } = refreshDiagnosticSnapshot(CATALOG, entry.targetKey, live, overlay);
    const after = doc.targets.find((t) => t.targetKey === entry.targetKey);
    expect(after.resolvedInputs).toMatchObject({ ...live, ...overlay });
    expect(after.qualification).toEqual(entry.qualification);
    expect(record.before.platformManifestDigest).toBe(entry.resolvedInputs.platformManifestDigest);
    expect(record.before.liveOverlayBaseDigest).toBe(entry.resolvedInputs.liveOverlayBaseDigest);
    expect(record.after).toEqual({ ...live, ...overlay });
    // Every other target and the input document are untouched.
    expect(entry.resolvedInputs.platformManifestDigest).not.toBe(live.platformManifestDigest);
    for (const t of doc.targets.filter((x) => x.targetKey !== entry.targetKey)) {
      expect(t).toEqual(CATALOG.targets.find((x) => x.targetKey === t.targetKey));
    }
    expect(() => refreshDiagnosticSnapshot(CATALOG, "nope:gnome:linux/amd64", live)).toThrow(/no catalog target/);
  });

  test("an overlay-pinned target refuses an image-only or stale-overlay refresh", () => {
    // iso-builder run 42894083700: the image moved 80f53cbc -> 5edcb582, only
    // the image pins were refreshed, and the engine refused the pair.
    const entry = catalogEntryFor(CATALOG, "tuna-os/skipjack:gnome", "linux/amd64");
    expect(entry.resolvedInputs.liveOverlayBaseDigest).toBe(entry.resolvedInputs.platformManifestDigest);
    const live = { indexDigest: h("1"), platformManifestDigest: h("a"), configDigest: h("c") };
    expect(() => refreshDiagnosticSnapshot(CATALOG, entry.targetKey, live))
      .toThrow(/pins a live overlay bound to .*needs the overlay pins refreshed too/);
    expect(() => refreshDiagnosticSnapshot(CATALOG, entry.targetKey, live,
      { liveOverlayDigest: h("f"), liveOverlayBaseDigest: entry.resolvedInputs.platformManifestDigest }))
      .toThrow(/overlay is stale/);
    // An unmoved image needs no overlay refresh.
    const same = { ...live, platformManifestDigest: entry.resolvedInputs.platformManifestDigest };
    expect(() => refreshDiagnosticSnapshot(CATALOG, entry.targetKey, same)).not.toThrow();
  });

  test("a refreshed pin reaches the build request while the target stays gated by the app", async ({ page }) => {
    const entry = catalogEntryFor(CATALOG, IMAGE, PLATFORM);
    const live = { indexDigest: h("1"), platformManifestDigest: h("a"), configDigest: h("c") };
    const overlay = { liveOverlayDigest: h("f"), liveOverlayBaseDigest: h("a") };
    const { doc } = refreshDiagnosticSnapshot(CATALOG, entry.targetKey, live, overlay);
    await page.route("**/catalog-snapshot.json", (route) => route.fulfill({ json: doc }));
    await page.goto(PRESET);
    await inspectPreset(page);
    await expect(page.locator("#stage")).toContainText("Browser build unavailable");
    await expect(page.locator("#build")).toBeDisabled();  // no grant: still refused
    await expect(page.locator("#fallbackcard")).toBeVisible();
    const request = JSON.parse(await page.locator("#fallbackjson").textContent());
    expect(request.resolvedInputs).toMatchObject({ ...live, ...overlay });
    expect(request.qualificationId).toBeUndefined();
  });

  test("the page builds the published image of the edition's target", () => {
    expect(pageImageFor(CATALOG, "tuna-os/skipjack:gnome", "linux/amd64")).toBe("tuna-os/skipjack:gnome");
    expect(pageImageFor(CATALOG, "tuna-os/skipjack:gnome")).toBe("tuna-os/skipjack:gnome");
    // flounder-sid publishes as flounder:<flavor>-sid (publish_name + tag_suffix).
    expect(pageImageFor(CATALOG, "tuna-os/flounder-sid:gnome", "linux/amd64")).toBe("tuna-os/flounder:gnome-sid");
    expect(pageImageFor(CATALOG, "tuna-os/nope:gnome", "linux/amd64")).toBe("tuna-os/nope:gnome");
  });

  test("a renamed target's published image reaches the request with the target's identity", async ({ page }) => {
    const image = pageImageFor(CATALOG, "tuna-os/flounder-sid:gnome", PLATFORM);
    await page.addInitScript(installStrictObservedGrant, {
      kind: "strict-observed", image, platform: PLATFORM, installMode: "both", route: "retained-iso-roundtrip" });
    await page.goto(`/?image=${encodeURIComponent(image)}`);
    await page.locator("#introspect").click();
    await expect(page.locator(".badge.status")).toContainText("not-assessed");
    const request = await page.evaluate(() => globalThis.tboxGetBuildRequest());
    expect(request.image).toBe("ghcr.io/tuna-os/flounder:gnome-sid");
    expect(request.target).toMatchObject({ variant: "flounder-sid", flavor: "gnome", platform: PLATFORM });
    expect(request.qualificationId).toBeUndefined();
  });
});

test.describe("evidence labelling", () => {
  const input = () => ({
    iso: { sha256: `sha256:${"a".repeat(64)}`, sizeBytes: 32 },
    wasm: { sha256: `sha256:${"b".repeat(64)}`, sizeBytes: 8 },
    browser: { product: "HeadlessChrome/140.0.1.2", userAgent: "fixture" },
    phasesMs: { inspect: 1, build: 2, save: 3 },
  });

  test("a diagnostic build record says diagnostic-unqualified and names the gate reason", () => {
    const rec = diagnosticRecord({ ...input(), diagnostic: { image: IMAGE, platform: PLATFORM, gateReason: "unqualified (incomplete-qualification-provenance)" } });
    expect(rec.qualification).toBe("diagnostic-unqualified");
    expect(rec.diagnosticUnqualified).toEqual({
      label: "diagnostic, unqualified build", image: IMAGE, platform: PLATFORM,
      gateReason: "unqualified (incomplete-qualification-provenance)",
    });
    const pins = { targetKey: "skipjack:gnome:linux/amd64", before: {}, after: {} };
    expect(diagnosticRecord({ ...input(), diagnostic: { image: IMAGE, gateReason: "x", catalogPins: pins } }).diagnosticUnqualified.catalogPins).toEqual(pins);
  });

  test("a record without a diagnostic grant is unchanged", () => {
    const rec = diagnosticRecord(input());
    expect(rec.qualification).toBe("not-assessed");
    expect(rec.diagnosticUnqualified).toBeUndefined();
  });

  test("a diagnostic label without image or reason is rejected", () => {
    expect(() => diagnosticRecord({ ...input(), diagnostic: { image: IMAGE } })).toThrow(/diagnostic label/);
    expect(() => diagnosticRecord({ ...input(), diagnostic: { gateReason: "x" } })).toThrow(/diagnostic label/);
  });

  test("the @full spec labels the browser evidence file and the app status it read", async () => {
    const src = fs.readFileSync(path.join(__dirname, "builder.spec.js"), "utf8");
    expect(src).toMatch(/qualification: "diagnostic-unqualified"/);
    expect(src).toMatch(/toContain\("diagnostic-unqualified"\)/);
    expect(src).toMatch(/buildResult, diagnostic,/);
  });
});

test.describe("production code and CI wiring", () => {
  test("the deployed app never reads the CI environment variables", () => {
    const app = path.join(ROOT, "app/public");
    for (const f of fs.readdirSync(app)) {
      if (!/\.(js|html|json)$/.test(f)) continue;
      const text = fs.readFileSync(path.join(app, f), "utf8");
      expect(text, f).not.toMatch(/DIAGNOSTIC_ALLOW_UNQUALIFIED|DIAGNOSTIC_TARGET|process\.env/);
    }
  });

  test("only the full-matrix build step can set the override, only for a named cell", () => {
    const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const lines = wf.split("\n");
    const hits = lines.map((l, i) => [l, i]).filter(([l]) => /DIAGNOSTIC_ALLOW_UNQUALIFIED:/.test(l));
    // Two build steps may exist: full-gpu-build (hosted runner, uploads the
    // ISO for a karnataka guest) and full-matrix (builds itself when that job
    // did not). Each is the @full build step of its job.
    expect(hits).toHaveLength(2);
    for (const [line, idx] of hits) {
      expect(line).toContain("diagnostic_unqualified");
      expect(line).toContain("inputs.only");
      // The nearest preceding step header is the @full build step.
      const header = lines.slice(0, idx).reverse().find((l) => /^      - name:/.test(l));
      expect(header).toContain("build ${{ matrix.edition.ref }}");
    }
    const jobs = hits.map(([, idx]) => lines.slice(0, idx).reverse().find((l) => /^  [a-z-]+:$/.test(l)));
    expect(jobs).toEqual(["  full-gpu-build:", "  full-matrix:"]);
    expect(wf).toMatch(/DIAGNOSTIC_TARGET: \$\{\{ contains\(matrix\.edition\.ref/);
    // Input defaults off.
    expect(wf).toMatch(/diagnostic_unqualified:\n\s+description:[^\n]*\n\s+type: boolean\n\s+default: false/);
  });

  test("a refused full-build cell fails within seconds with the gate reason, not after the 5 min stall watchdog", async () => {
    test.setTimeout(180_000);
    // A cell the catalog still refuses with no-qualification-receipt. Chosen
    // from the committed snapshot rather than hardcoded: catalog syncs qualify
    // cells over time, and a fixed name starts a real build once it does.
    const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, "app/public/catalog-snapshot.json"), "utf8"));
    const cell = snapshot.targets.find((t) =>
      t.availability.available && t.availability.ociPlatform.architecture === "amd64" &&
      t.qualification.status === "unqualified" && t.qualification.reason === "no-qualification-receipt" &&
      // Not a renamed target: its identity must equal its published ref.
      t.targetKey === `${t.publication.ref.replace(/^ghcr\.io\/tuna-os\//, "")}:linux/amd64`);
    expect(cell, "catalog has no amd64 cell refused with no-qualification-receipt").toBeTruthy();
    const refused = cell.publication.ref.replace(/^ghcr\.io\//, "");
    const slug = refused.replace(/^tuna-os\//, "").replace(":", "-");
    const env = { ...process.env, TBOX_E2E_FULL: "1", TBOX_E2E_IMAGE: refused, TBOX_E2E_PLATFORM: PLATFORM };
    for (const k of ["DIAGNOSTIC_ALLOW_UNQUALIFIED", "DIAGNOSTIC_TARGET"]) delete env[k];
    const summary = path.join(require("os").tmpdir(), `gate-summary-${process.pid}.md`);
    const failureRoot = fs.mkdtempSync(path.join(require("os").tmpdir(), "pair-early-failure-"));
    env.TBOX_E2E_PAIR = "1";
    env.TBOX_E2E_SAMPLE = "1";
    env.TBOX_E2E_CACHE_MODE = "cold";
    env.TBOX_E2E_PAIR_STATE = path.join(failureRoot, "pair-inputs.json");
    env.TBOX_E2E_EVIDENCE = path.join(failureRoot, `qual-evidence-${slug}-s1.json`);
    fs.rmSync(summary, { force: true });
    env.GITHUB_STEP_SUMMARY = summary;
    const started = Date.now();
    const r = spawnSync("npx", ["playwright", "test", "--grep", "full build streams a bootable ISO", "--timeout=120000"], {
      cwd: path.resolve(__dirname, ".."), env, encoding: "utf8", timeout: 150_000,
    });
    const elapsed = (Date.now() - started) / 1000;
    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status, out).not.toBe(0);
    expect(out).toContain(`browser build gated for ${refused}`);
    expect(out).toContain("no-qualification-receipt");
    expect(out).toContain("diagnostic override was NOT requested");
    expect(out).not.toContain("wedged");
    expect(elapsed).toBeLessThan(100);
    const md = fs.readFileSync(summary, "utf8");
    expect(md).toContain("no-qualification-receipt");
    const failed = JSON.parse(fs.readFileSync(path.join(failureRoot, `failed-build-qual-evidence-${slug}-s1.json`), "utf8"));
    expect(failed.kind).toBe("failed-browser-build-measurements");
    expect(failed.run.outcome).toBe("failed");
    expect(failed.phase).toBe("inspect");
    expect(failed.error.message).toContain("no-qualification-receipt");
    expect(failed.elapsedMs).toBeGreaterThan(0);
    expect(failed.phaseElapsedMs).toBeGreaterThan(0);
    expect(failed.registryTransfers.observer.networkRequestsSeen).toBeGreaterThan(0);
    expect(failed.fixedIdentity.environment.frontendRevision).toMatch(/^[0-9a-f]{40}$/);
    expect(failed.outputIntegrity).toBe("not-established");
    expect(failed.iso).toBeUndefined();
    expect(fs.existsSync(env.TBOX_E2E_EVIDENCE)).toBe(false);
    fs.rmSync(failureRoot, { recursive: true, force: true });
    fs.rmSync(summary, { force: true });
  });
});
