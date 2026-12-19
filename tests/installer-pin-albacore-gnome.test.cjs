const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const KEY = "albacore:gnome:linux/amd64";
const load = (rel) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", rel), "utf8"));
const pinOf = (rel) => {
  const target = load(rel).targets.find((t) => t.targetKey === KEY);
  assert.ok(target, `${rel} has target ${KEY}`);
  return target.installer;
};
const DIGEST = /^sha256:[0-9a-f]{64}$/;

test("albacore:gnome installer pin is well formed", () => {
  const pin = pinOf("app/public/catalog-snapshot.json");
  assert.ok(pin && typeof pin === "object", "installer object present");
  assert.match(pin.ref, /^ghcr\.io\/tuna-os\/installer:albacore-gnome-\d{8}$/);
  for (const field of ["manifestDigest", "receiptDigest", "sha256"]) {
    assert.match(pin[field], DIGEST, field);
  }
  assert.ok(Number.isInteger(pin.sizeBytes) && pin.sizeBytes > 0);
  assert.ok(
    pin.cosignIdentity.startsWith(
      "https://github.com/tuna-os/tunaOS/.github/workflows/image-installer.yml@",
    ),
  );
});

test("albacore:gnome installer pin is identical in the native snapshot", () => {
  assert.deepStrictEqual(
    pinOf("native/catalog-snapshot.json"),
    pinOf("app/public/catalog-snapshot.json"),
  );
});
