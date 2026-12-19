// The installer image is the default; the old in-tab live ISO build stays as a
// clearly labelled fallback until it is retired (tuna-os/iso-builder#664,
// ADR 0018: two :stable promotions after the switch).
//
// No engine runs here: the spec checks which actions the page offers for a
// pinned cell, not the bytes (write-medium.spec.js covers the write).
const { test, expect } = require("@playwright/test");
const snapshot = require("../../app/public/catalog-snapshot.json");

const PIN = {
  ref: "ghcr.io/tuna-os/installer:synthetic-20261212",
  manifestDigest: `sha256:${"a".repeat(64)}`,
  sha256: `sha256:${"b".repeat(64)}`,
  sizeBytes: 6 * 1024 * 1024,
  receiptDigest: `sha256:${"c".repeat(64)}`,
  cosignIdentity: "https://github.com/tuna-os/tunaOS/.github/workflows/image-installer.yml@refs/heads/main",
};

function catalog({ pinned }) {
  const doc = structuredClone(snapshot);
  for (const entry of doc.targets) {
    if (pinned && entry.availability.available) entry.installer = { ...PIN };
  }
  return doc;
}

async function stub(page, doc, { deviceMemory = 16 } = {}) {
  await page.route("**/wasm_exec.js", (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
  await page.route("**/tbox.wasm", (route) => route.abort());
  await page.route("**/catalog-snapshot.json", (route) => route.fulfill({ json: doc }));
  await page.route("**/downloads.json", (route) => route.fulfill({ json: { schemaVersion: 1, prebuilt: {}, mediaWriter: null } }));
  await page.route("https://**/*", (route) => route.abort());
  await page.addInitScript(({ deviceMemory }) => {
    Object.defineProperty(navigator, "deviceMemory", { value: deviceMemory, configurable: true });
    navigator.storage.estimate = async () => ({ quota: 100e9, usage: 0 });
    Object.defineProperty(navigator, "userAgentData", { value: { platform: "Linux" }, configurable: true });
  }, { deviceMemory });
}

async function openQuick(page, doc, options) {
  await stub(page, doc, options);
  await page.goto("/");
  await page.waitForFunction(() => window.tboxQuickRoute && document.querySelectorAll("#quick-desktops input").length > 0);
}

test.describe("legacy ISO build as the fallback", () => {
  test.describe.configure({ timeout: 120_000 });

  test("a pinned, buildable cell defaults to the installer image and labels the old build as the fallback", async ({ page }) => {
    await openQuick(page, catalog({ pinned: true }));
    const route = await page.evaluate(() => window.tboxQuickRoute());
    expect(route.kind).toBe("installer");
    await expect(page.locator("#quick-download")).toHaveText("Download the installer image");
    await expect(page.locator("#quick-legacy")).toBeVisible();
    await expect(page.locator("#quick-legacy")).toContainText("Fallback");
    await expect(page.locator("#quick-legacy-note")).not.toBeEmpty();
    // The stick must hold the whole image: 6 MiB rounds up to 1 GB.
    await expect(page.locator("#quick-usb")).toContainText("1 GB");
  });

  test("no fallback where this browser could not build the old ISO", async ({ page }) => {
    // 2 GB device memory blocks the legacy build but not the stream.
    await openQuick(page, catalog({ pinned: true }), { deviceMemory: 2 });
    const route = await page.evaluate(() => window.tboxQuickRoute());
    expect(route.kind).toBe("installer");
    await expect(page.locator("#quick-legacy")).toBeHidden();
  });

  test("a cell with no pin keeps the old build as its only route, with no fallback line", async ({ page }) => {
    await openQuick(page, catalog({ pinned: false }));
    const route = await page.evaluate(() => window.tboxQuickRoute());
    expect(route.kind).not.toBe("installer");
    await expect(page.locator("#quick-legacy")).toBeHidden();
  });

  test("the full builder keeps Build ISO enabled, labelled as the fallback", async ({ page }) => {
    const doc = catalog({ pinned: true });
    const entry = doc.targets.find((e) => e.availability.available && e.qualification.status === "qualified"
      && e.target.platform === "linux/amd64" && !e.target.flavor.startsWith("base"));
    await stub(page, doc);
    const params = new URLSearchParams({
      customize: "1",
      variant: entry.target.variant,
      flavor: entry.target.flavor,
      platform: entry.target.platform,
    });
    await page.goto(`/?${params.toString()}`);
    await page.evaluate(() => {
      document.getElementById("image").dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect(page.locator("#mediumcard")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#build")).toHaveText("Build the old live ISO (fallback)");
    // Checking the image is what makes a build possible at all; a pinned
    // cell no longer switches it off.
    await page.locator("#introspect").click();
    await expect(page.locator("#stage")).toContainText("prepared installer image", { timeout: 30_000 });
    await expect(page.locator("#build")).toBeEnabled();
    await expect(page.locator("#build")).toHaveText("Build the old live ISO (fallback)");
  });
});
