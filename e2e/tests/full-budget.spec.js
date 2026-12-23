// Contract for the @full time budgets. Measured in run 40229060979: a
// catalog-pinned target spends the whole layer pull, unpack and EROFS authoring
// (~18.5 min on a hosted runner) after the build click, so the download wait
// must be longer than the inspect wait and both must fit the per-test cap.
// A target outside the catalog does the pull and unpack during inspect instead
// (run 51273148225), so it gets another split of the same total.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { removeSavePicker, buildFailedSignature, phaseBudgets, timeLimitNote } = require("./full-harness");
const { catalogEntryFor } = require("./diagnostic-gate");
const CATALOG = require("../../app/public/catalog-snapshot.json");

const spec = fs.readFileSync(path.join(__dirname, "builder.spec.js"), "utf8");
// The @full command line (and its per-test cap) lives in the justfile's full-build recipe.
const workflow = ["../../.github/workflows/ci.yml", "../../justfile"]
  .map((f) => fs.readFileSync(path.join(__dirname, f), "utf8")).join("\n");
const num = (src, name) => Number(new RegExp(`const ${name} = Number\\(process\\.env\\.[A-Z0-9_]+ \\|\\| ([0-9_]+)\\)`).exec(src)[1].replaceAll("_", ""));
const cap = Number(/--grep @full --timeout=([0-9]+)/.exec(workflow)[1]);
const MIN = 60_000;

// The budgets the @full test picks for an image, with the spec's own defaults.
function budgetsFor(image, env = {}) {
  const value = (name) => Number(env[`TBOX_E2E_${name}`] || num(spec, name));
  return phaseBudgets({
    cataloged: catalogEntryFor(CATALOG, image, "linux/amd64") !== null,
    env,
    catalog: { inspectMs: value("WAIT_MS"), buildMs: value("BUILD_WAIT_MS") },
    uncataloged: { inspectMs: value("UNCATALOGED_WAIT_MS"), buildMs: value("UNCATALOGED_BUILD_WAIT_MS") },
  });
}
const CATALOGED = "tuna-os/skipjack:gnome";
const UNCATALOGED = "ublue-os/aurora:stable";

test.describe("full-build budgets", () => {
  test("the download wait uses the build budget, the inspect wait the inspect budget", () => {
    expect(spec).toMatch(/waitForEvent\("download", \{ timeout: budgets\.buildMs \}\)/);
    expect(spec).toMatch(/toBeEnabled\(\{ timeout: budgets\.inspectMs \}\)/);
    expect(spec).toMatch(/null, \{ timeout: budgets\.inspectMs, polling: 500 \}\)/);
    expect(spec).toMatch(/cataloged = catalogEntryFor\(CATALOG, IMAGE, process\.env\.TBOX_E2E_PLATFORM \|\| undefined\) !== null/);
  });

  test("a catalog target gets 20 min inspect and 70 min build", () => {
    expect(budgetsFor(CATALOGED)).toEqual({ inspectMs: 20 * MIN, buildMs: 70 * MIN });
  });

  test("a target outside the catalog gets 40 min inspect and 50 min build", () => {
    expect(budgetsFor(UNCATALOGED)).toEqual({ inspectMs: 40 * MIN, buildMs: 50 * MIN });
  });

  test("an explicit environment budget wins for every target", () => {
    for (const image of [CATALOGED, UNCATALOGED]) {
      expect(budgetsFor(image, { TBOX_E2E_WAIT_MS: "1000" }).inspectMs).toBe(1000);
      expect(budgetsFor(image, { TBOX_E2E_BUILD_WAIT_MS: "2000" }).buildMs).toBe(2000);
    }
    const both = { TBOX_E2E_WAIT_MS: "1000", TBOX_E2E_UNCATALOGED_WAIT_MS: "3000" };
    expect(budgetsFor(UNCATALOGED, both).inspectMs).toBe(1000);
    expect(budgetsFor(UNCATALOGED, { TBOX_E2E_UNCATALOGED_WAIT_MS: "3000" })).toEqual({ inspectMs: 3000, buildMs: 50 * MIN });
    expect(budgetsFor(CATALOGED, { TBOX_E2E_UNCATALOGED_WAIT_MS: "3000" }).inspectMs).toBe(20 * MIN);
  });

  test("both splits have the same total and fit the per-test cap", () => {
    const totals = [CATALOGED, UNCATALOGED].map((image) => budgetsFor(image)).map((b) => b.inspectMs + b.buildMs);
    expect(totals[0]).toBe(totals[1]);
    for (const total of totals) expect(total).toBeLessThan(cap);
  });

  test("an expired inspect limit reports the last stage and when progress last moved", () => {
    const sig = "Processing layers|216/256|opfs=100";
    const note = timeLimitNote({ what: "inspect", limitMs: 40 * MIN, sig, sinceMovedMs: 12_400 });
    expect(note).toBe(`inspect time limit (40 min) ended; progress last moved 12 s ago; stage was at "${sig}"`);
    // Only the first lines of the error, cut at 200 characters, reach the CI
    // failure summary; the note is the second line.
    expect(note.length).toBeLessThan(200);
    expect(spec).toMatch(/never completed for \$\{IMAGE\}\\n` \+\s+\(note \? /);
    expect(spec).toMatch(/!death && !inspectWatch\.stopped\(\) && /);
  });

  test("the build budget exceeds the 18.5 min measured before ISO streaming and both fit the per-test cap", () => {
    const wait = num(spec, "WAIT_MS");
    const build = num(spec, "BUILD_WAIT_MS");
    expect(build).toBeGreaterThan(18.5 * 60_000 + 10 * 60_000);
    expect(wait + build).toBeLessThan(cap);
  });

  test("the stall signature counts origin storage growth", () => {
    expect(spec).toMatch(/navigator\.storage\.estimate\(\)\)\.usage/);
    expect(spec).toMatch(/\|opfs=\$\{grown\}/);
  });
});

const { test: fixtureTest, expect: fixtureExpect } = require("./fixtures");

fixtureTest.describe("full-build save path", () => {
  fixtureTest("headless Chromium rejects the save picker at once; the harness removes it", async ({ page }) => {
    await page.goto("/?customize=1");
    const before = await page.evaluate(async () => {
      if (typeof window.showSaveFilePicker !== "function") return { defined: false };
      try { await window.showSaveFilePicker(); return { defined: true, outcome: "resolved" }; }
      catch (e) { return { defined: true, outcome: e.name }; }
    });
    // Defined but unusable without a user gesture: the failure the CI run saw.
    fixtureExpect(before.defined).toBe(true);
    fixtureExpect(before.outcome).not.toBe("resolved");
    await page.evaluate(removeSavePicker);
    fixtureExpect(await page.evaluate(() => typeof window.showSaveFilePicker)).toBe("undefined");
  });

  fixtureTest("the @full spec installs the picker removal before navigation and fails fast on a failed build", () => {
    fixtureExpect(spec).toMatch(/addInitScript\(removeSavePicker\)/);
    fixtureExpect(spec.indexOf("addInitScript(removeSavePicker)")).toBeLessThan(spec.indexOf("await page.goto(`/?image="));
    fixtureExpect(buildFailedSignature("Build failed.|1/1|opfs=317")).toBe(true);
    fixtureExpect(buildFailedSignature("Build failed — storage quota exceeded.|1/1|opfs=1")).toBe(true);
    fixtureExpect(buildFailedSignature("Streaming ISO…|0/1|opfs=317")).toBe(false);
    fixtureExpect(buildFailedSignature("<unreadable>")).toBe(false);
    fixtureExpect(spec).toMatch(/what === "build" && buildFailedSignature\(sig\)/);
  });
});
