// Contract for the @full time budgets. Measured in run 40229060979: a
// catalog-pinned target spends the whole layer pull, unpack and EROFS authoring
// (~18.5 min on a hosted runner) after the build click, so the download wait
// must be longer than the inspect wait and both must fit the per-test cap.
// A target outside the catalog does the pull and unpack during inspect instead
// (run 51273148225), so both phases share one total: the build gets what the
// inspect left of it.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { removeSavePicker, buildFailedSignature, SHARED_WAIT_MS, buildWaitMs, timeLimitNote } = require("./full-harness");

const spec = fs.readFileSync(path.join(__dirname, "builder.spec.js"), "utf8");
// The @full command line (and its per-test cap) lives in the justfile's full-build recipe.
const workflow = ["../../.github/workflows/ci.yml", "../../justfile"]
  .map((f) => fs.readFileSync(path.join(__dirname, f), "utf8")).join("\n");
const num = (src, name) => Number(new RegExp(`const ${name} = Number\\(process\\.env\\.[A-Z0-9_]+ \\|\\| ([0-9_]+)\\)`).exec(src)[1].replaceAll("_", ""));
const cap = Number(/--grep @full --timeout=([0-9]+)/.exec(workflow)[1]);
const MIN = 60_000;

const WAIT_MS = num(spec, "WAIT_MS");
const BUILD_WAIT_MS = num(spec, "BUILD_WAIT_MS");
const buildWait = (inspectMs, env = {}, buildMs = BUILD_WAIT_MS) => buildWaitMs({ inspectMs, buildMs, env });

test.describe("full-build budgets", () => {
  test("the download wait uses what the inspect left, the inspect wait the inspect budget", () => {
    expect(spec).toMatch(/buildWait = buildWaitMs\(\{ inspectMs: phases\.inspectMs, buildMs: BUILD_WAIT_MS, env: process\.env \}\)/);
    expect(spec).toMatch(/waitForEvent\("download", \{ timeout: buildWait \}\)/);
    expect(spec).toMatch(/toBeEnabled\(\{ timeout: WAIT_MS \}\)/);
    expect(spec).toMatch(/null, \{ timeout: WAIT_MS, polling: 500 \}\)/);
  });

  test("an instant inspect (a catalog target) leaves the full 70 min for the build", () => {
    expect(buildWait(0)).toBe(70 * MIN);
    expect(buildWait(5_000)).toBe(70 * MIN);
    expect(buildWait(20 * MIN)).toBe(70 * MIN);
  });

  test("a 40 min inspect leaves 50 min for the build", () => {
    expect(WAIT_MS).toBe(40 * MIN);
    expect(buildWait(40 * MIN)).toBe(50 * MIN);
  });

  test("inspect and build never exceed the shared 90 min, which fits the per-test cap", () => {
    expect(SHARED_WAIT_MS).toBe(90 * MIN);
    expect(SHARED_WAIT_MS).toBeLessThan(cap);
    for (let inspectMs = 0; inspectMs <= WAIT_MS; inspectMs += MIN / 2) {
      expect(inspectMs + buildWait(inspectMs)).toBeLessThanOrEqual(SHARED_WAIT_MS);
    }
    // Playwright reads a timeout of 0 as "no timeout".
    expect(buildWait(SHARED_WAIT_MS + MIN)).toBeGreaterThan(0);
  });

  test("an explicit environment budget is used as given", () => {
    expect(spec).toMatch(/const WAIT_MS = Number\(process\.env\.TBOX_E2E_WAIT_MS \|\| /);
    expect(spec).toMatch(/const BUILD_WAIT_MS = Number\(process\.env\.TBOX_E2E_BUILD_WAIT_MS \|\| /);
    expect(buildWait(40 * MIN, { TBOX_E2E_BUILD_WAIT_MS: "2000" }, 2000)).toBe(2000);
    expect(buildWait(40 * MIN, { TBOX_E2E_BUILD_WAIT_MS: "6000000" }, 100 * MIN)).toBe(100 * MIN);
    // A longer inspect wait must not leave the build with nothing.
    expect(buildWait(95 * MIN, { TBOX_E2E_WAIT_MS: "6000000" })).toBe(70 * MIN);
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

  test("the smallest build wait exceeds the 18.5 min measured before ISO streaming", () => {
    expect(buildWait(WAIT_MS)).toBeGreaterThan(18.5 * MIN + 10 * MIN);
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
