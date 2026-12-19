"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const load = (p) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"));
const KEY = "albacore:gnome:linux/amd64";

function installerOf(snapshot) {
  const target = snapshot.targets.find((t) => t.targetKey === KEY);
  assert.ok(target, `${KEY} is in the snapshot`);
  assert.ok(target.installer, `${KEY} has an installer pin`);
  return target.installer;
}

const web = installerOf(load("app/public/catalog-snapshot.json"));
const native = installerOf(load("native/catalog-snapshot.json"));
const DIGEST = /^sha256:[0-9a-f]{64}$/;

test("installer ref is the albacore-gnome dated tag", () => {
  assert.match(web.ref, /^ghcr\.io\/tuna-os\/installer:albacore-gnome-\d{8}$/);
});

test("installer digests are sha256", () => {
  for (const k of ["manifestDigest", "receiptDigest", "sha256"]) {
    assert.match(web[k], DIGEST, k);
  }
});

test("installer size is a positive integer", () => {
  assert.ok(Number.isInteger(web.sizeBytes) && web.sizeBytes > 0);
});

test("cosign identity is the installer workflow", () => {
  assert.ok(
    web.cosignIdentity.startsWith(
      "https://github.com/tuna-os/tunaOS/.github/workflows/image-installer.yml@",
    ),
  );
});

test("pin is identical in the web and native snapshots", () => {
  assert.deepStrictEqual(native, web);
});
