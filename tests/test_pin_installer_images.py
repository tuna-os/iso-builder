"""Tests for scripts/pin-installer-images.py: the step that verifies a published
installer image and pins it in the catalog (#664, #665).

The registry and cosign are fakes: no network, no Sigstore. The tests cover
the image contract checks, the receipt cross-checks, newest-tag selection with
fallback, matching to catalog targets, and the reseal that
scripts/verify-catalog.py accepts.
"""
import base64
import copy
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def _load(name, rel):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


pin = _load("pin_installer_images", "scripts/pin-installer-images.py")
CONFIG = json.loads((ROOT / "scripts/installer-images.json").read_text())
REPO = "ghcr.io/tuna-os/installer"


def sha(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def make_image(cell="albacore:gnome", base="ghcr.io/tuna-os/albacore:gnome", size=3 << 20, receipt=None):
    raw_sha = sha(b"raw-" + cell.encode())
    config = {"schemaVersion": 1, "totalSize": size, "sha256": raw_sha,
              "chunks": [{"offset": 0, "length": size - 1024, "sha256": sha(b"a")},
                         {"offset": size - 1024, "length": 1024, "sha256": sha(b"b")}]}
    config_raw = json.dumps(config).encode()
    receipt_digest = receipt or sha(b"receipt-" + cell.encode())
    manifest = {
        "schemaVersion": 2, "mediaType": pin.MANIFEST_TYPE,
        "config": {"mediaType": pin.CONFIG_TYPE, "digest": sha(config_raw), "size": len(config_raw)},
        "layers": [{"mediaType": pin.CHUNK_TYPE, "digest": sha(b"1"), "size": 1},
                   {"mediaType": pin.CHUNK_TYPE, "digest": sha(b"2"), "size": 1}],
        "annotations": {pin.ANN_CELL: cell, pin.ANN_BASE: base, pin.ANN_RECEIPT: receipt_digest},
    }
    manifest_raw = json.dumps(manifest).encode()
    return {"manifest": manifest_raw, "config": config_raw, "digest": sha(manifest_raw),
            "rawSha": raw_sha, "size": size, "receiptDigest": receipt_digest, "cell": cell}


class FakeRegistry:
    def __init__(self, images):  # {(repository, tag): image}
        self.images = images

    def tags(self, host, repo):
        return [tag for (r, tag) in self.images if r == f"{host}/{repo}"]

    def get(self, host, repo, path, accept=""):
        repository = f"{host}/{repo}"
        if path.startswith("manifests/"):
            img = self.images.get((repository, path.split("/", 1)[1]))
            if not img:
                raise pin.Reject("404")
            return img["manifest"], {}
        for img in self.images.values():
            if path == f"blobs/{json.loads(img['manifest'])['config']['digest']}":
                return img["config"], {}
        raise pin.Reject("404")


def predicate_for(img, **over):
    stages = [{"id": s, "status": "pass"} for s in ("live-boot", "install", "switch-rollback")]
    receipt = {"cell": img["cell"], "medium": {"sha256": img["rawSha"], "size": img["size"]},
               "lanes": {"usb": stages, "cdrom": copy.deepcopy(stages)}}
    receipt.update(over)
    return {"receiptDigest": img["receiptDigest"], "receipt": receipt}


class FakeCosign:
    """Signs what `signed` names: {digest: predicate}. Records each call."""

    def __init__(self, signed):
        self.signed, self.calls = signed, []

    def __call__(self, args):
        self.calls.append(args)
        digest = args[1].rsplit("@", 1)[1]
        if digest not in self.signed:
            raise pin.Reject("cosign verify failed: no signature")
        if args[0] == "verify":
            return "[]"
        statement = {"predicateType": CONFIG["receiptPredicateType"],
                     "subject": [{"name": REPO, "digest": {"sha256": digest.split(":", 1)[1]}}],
                     "predicate": self.signed[digest]}
        payload = base64.b64encode(json.dumps(statement).encode()).decode()
        return json.dumps({"payloadType": "application/vnd.in-toto+json", "payload": payload}) + "\n"


def snapshot(*cells, platform="linux/amd64"):
    targets = []
    for cell in cells:
        variant, flavor = cell.split(":")
        targets.append({
            "targetKey": f"{cell}:{platform}",
            "target": {"variant": variant, "flavor": flavor, "platform": platform},
            "publication": {"ref": f"ghcr.io/tuna-os/{variant}:{flavor}"},
        })
    return {"targets": targets, "snapshotDigest": "sha256:" + "0" * 64}


def run(images, signed, doc):
    logs = []
    pins = pin.resolve(CONFIG, FakeRegistry(images), FakeCosign(signed), logs.append)
    pin.apply(doc, pins, CONFIG["platform"], logs.append)
    return doc, logs


def test_config_names_the_tunaos_repository_and_main_signer():
    signer = CONFIG["repositories"][REPO]
    assert signer["sourceRepository"] == "tuna-os/tunaOS"
    assert signer["sourceRef"] == "refs/heads/main"
    assert signer["identityRegexp"].endswith("image-installer\\.yml@refs/heads/main$")


def test_tag_pattern_groups_dated_tags_newest_first():
    tags = ["albacore-gnome-20261212", "albacore-gnome-20261215", "bonito-rawhide-kde-20261201",
            "sha256-59ee42caf0efee9aa867babb4c8cbe0154ff306522839d6fc1ebd98e637a4f0a", "latest"]
    got = pin.newest_per_cell(tags, CONFIG["tagPattern"])
    assert got == {"albacore-gnome": ["albacore-gnome-20261215", "albacore-gnome-20261212"],
                   "bonito-rawhide-kde": ["bonito-rawhide-kde-20261201"]}


def test_pins_a_verified_image_on_its_amd64_target():
    img = make_image()
    doc, _ = run({(REPO, "albacore-gnome-20261212"): img}, {img["digest"]: predicate_for(img)},
                 snapshot("albacore:gnome", "albacore:kde"))
    gnome, kde = doc["targets"]
    assert gnome["installer"] == {
        "ref": f"{REPO}:albacore-gnome-20261212", "manifestDigest": img["digest"],
        "sha256": img["rawSha"], "sizeBytes": img["size"], "receiptDigest": img["receiptDigest"],
        "cosignIdentity": CONFIG["repositories"][REPO]["identity"],
    }
    assert "installer" not in kde
    assert doc["snapshotDigest"] == pin.snapshot_digest(doc["targets"])


def test_cosign_is_called_with_the_repository_signer_policy():
    img = make_image()
    cosign = FakeCosign({img["digest"]: predicate_for(img)})
    pin.resolve(CONFIG, FakeRegistry({(REPO, "albacore-gnome-20261212"): img}), cosign, lambda _: None)
    verify, attest = cosign.calls
    assert verify[:2] == ["verify", f"{REPO}@{img['digest']}"]
    assert attest[:4] == ["verify-attestation", f"{REPO}@{img['digest']}", "--type", CONFIG["receiptPredicateType"]]
    for call in (verify, attest):
        flags = dict(zip(call[::1], call[1::1]))
        assert flags["--certificate-github-workflow-repository"] == "tuna-os/tunaOS"
        assert flags["--certificate-github-workflow-ref"] == "refs/heads/main"
        assert flags["--certificate-oidc-issuer"] == CONFIG["oidcIssuer"]


def test_unsigned_newest_falls_back_to_the_older_signed_tag():
    old, new = make_image(), make_image(size=4 << 20)
    doc, logs = run({(REPO, "albacore-gnome-20261212"): old, (REPO, "albacore-gnome-20261216"): new},
                    {old["digest"]: predicate_for(old)}, snapshot("albacore:gnome"))
    assert doc["targets"][0]["installer"]["manifestDigest"] == old["digest"]
    assert any("20261216: skipped" in line for line in logs)


@pytest.mark.parametrize("change, why", [
    (lambda img, p: p.update(receiptDigest="sha256:" + "1" * 64), "receiptDigest"),
    (lambda img, p: p["receipt"].update(cell="albacore:kde"), "cell"),
    (lambda img, p: p["receipt"]["medium"].update(size=1), "other bytes"),
    (lambda img, p: p["receipt"]["lanes"]["usb"][1].update(status="fail"), "did not pass"),
    (lambda img, p: p["receipt"].update(lanes={}), "did not pass"),
])
def test_receipt_mismatch_refuses_the_pin(change, why):
    img = make_image()
    predicate = predicate_for(img)
    change(img, predicate)
    doc, logs = run({(REPO, "albacore-gnome-20261212"): img}, {img["digest"]: predicate}, snapshot("albacore:gnome"))
    assert "installer" not in doc["targets"][0]
    assert any(why in line for line in logs)


def test_image_contract_is_checked():
    img = make_image()
    manifest = json.loads(img["manifest"])
    manifest["layers"][0]["mediaType"] = "application/vnd.oci.image.layer.v1.tar+gzip"
    img["manifest"] = json.dumps(manifest).encode()
    img["digest"] = sha(img["manifest"])
    doc, logs = run({(REPO, "albacore-gnome-20261212"): img}, {img["digest"]: predicate_for(img)},
                    snapshot("albacore:gnome"))
    assert "installer" not in doc["targets"][0]
    assert any("not an installer chunk" in line for line in logs)


def test_tag_and_cell_annotation_must_agree():
    img = make_image(cell="albacore:kde")
    doc, logs = run({(REPO, "albacore-gnome-20261212"): img}, {img["digest"]: predicate_for(img)},
                    snapshot("albacore:gnome", "albacore:kde"))
    assert all("installer" not in e for e in doc["targets"])
    assert any("is cell 'albacore:kde'" in line for line in logs)


def test_base_image_must_be_what_the_target_publishes():
    img = make_image(base="ghcr.io/tuna-os/albacore:gnome-hwe")
    doc, logs = run({(REPO, "albacore-gnome-20261212"): img}, {img["digest"]: predicate_for(img)},
                    snapshot("albacore:gnome"))
    assert "installer" not in doc["targets"][0]
    assert any("medium built from" in line for line in logs)


def test_other_platforms_are_not_pinned():
    img = make_image()
    doc, _ = run({(REPO, "albacore-gnome-20261212"): img}, {img["digest"]: predicate_for(img)},
                 snapshot("albacore:gnome", platform="linux/amd64/v2"))
    assert "installer" not in doc["targets"][0]


def test_a_stale_pin_is_removed():
    doc = snapshot("albacore:gnome")
    doc["targets"][0]["installer"] = {"ref": f"{REPO}:albacore-gnome-20261101"}
    doc, logs = run({}, {}, doc)
    assert "installer" not in doc["targets"][0]
    assert any("pin removed" in line for line in logs)


def test_pinned_snapshot_passes_verify_catalog(tmp_path):
    """The reseal and the pin shape are what the importer accepts."""
    vc = _load("verify_catalog", "scripts/verify-catalog.py")
    doc = json.loads((ROOT / "app/public/catalog-snapshot.json").read_text())
    img = make_image()
    pins = pin.resolve(CONFIG, FakeRegistry({(REPO, "albacore-gnome-20261212"): img}),
                       FakeCosign({img["digest"]: predicate_for(img)}), lambda _: None)
    for entry in doc["targets"]:
        if entry["targetKey"] == "albacore:gnome:linux/amd64":
            pins["albacore:gnome"]["baseImage"] = entry["publication"]["ref"]
    pin.apply(doc, pins, CONFIG["platform"], lambda _: None)
    assert sum("installer" in e for e in doc["targets"]) == 1
    out = tmp_path / "snap.json"
    out.write_text(json.dumps(doc))
    assert vc.validate_snapshot(out)["snapshotDigest"] == doc["snapshotDigest"]
