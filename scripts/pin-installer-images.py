#!/usr/bin/env python3
"""Pin the newest verified installer image of each cell into a catalog snapshot.

tunaOS CI publishes one prepared installer image per cell (ADR 0018,
.github/workflows/image-installer.yml) on ghcr.io, by digest, with a keyless
cosign signature and a receipt attestation. The browser builder (#664) and
Media Writer (#665) write that image when the catalog entry carries an
`installer` pin. The browser engine has no Sigstore verifier: the catalog is
its trust anchor. So this script is where the signature is checked, before a
digest reaches the catalog.

For every repository in scripts/installer-images.json (the one place that
names them) it:

1. lists the tags and keeps the newest `<cell tag>-<YYYYMMDD>` per cell;
2. reads the manifest and the config blob and checks the image contract
   (tacklebox docs/write-medium.md, "Image contract (v1)");
3. runs `cosign verify` and `cosign verify-attestation` with the repository's
   signer, and checks that the attested receipt names the same cell, the same
   raw sha256 and size, the receipt digest of the manifest annotation, and that
   every stage of every lane passed;
4. pins it on the catalog target whose variant:flavor is the cell, on the
   configured platform, when the target publishes the image the medium was
   built from (annotation `org.tunaos.installer.base-image`).

A cell whose newest image fails a check falls back to its next older tag. A
target with no verified image loses its pin: a stale digest that the
retention job has deleted would only fail at download time.

Usage:
  pin-installer-images.py SNAPSHOT [-o OUT] [--config FILE]

It rewrites snapshotDigest and writes OUT (default: SNAPSHOT). Import the
result with `just catalog-sync OUT`. Needs network access and `cosign`.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "scripts" / "installer-images.json"

MANIFEST_TYPE = "application/vnd.oci.image.manifest.v1+json"
CONFIG_TYPE = "application/vnd.tunaos.installer.config.v1+json"
CHUNK_TYPE = "application/vnd.tunaos.installer.chunk.v1+zstd"
ANN_CELL = "org.tunaos.installer.cell"
ANN_BASE = "org.tunaos.installer.base-image"
ANN_RECEIPT = "org.tunaos.installer.receipt-sha256"
DIGEST_RE = re.compile(r"^sha256:[0-9a-f]{64}$")


class Reject(Exception):
    """This image cannot be pinned; the message says why."""


def sha256(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def snapshot_digest(targets: list) -> str:
    """The same canonical form scripts/verify-catalog.py checks."""
    canonical = json.dumps(targets, sort_keys=True, separators=(",", ":"),
                           ensure_ascii=True, allow_nan=False).encode("utf-8")
    return sha256(canonical)


# ── registry (anonymous pull, OCI distribution API) ──────────────────────────

class Registry:
    """Anonymous reads from an OCI registry that uses Bearer token challenges."""

    def __init__(self, opener: Callable = urllib.request.urlopen):
        self._open = opener
        self._tokens: dict[str, str] = {}

    def _token(self, challenge: str, repo: str) -> str:
        params = dict(re.findall(r'(\w+)="([^"]*)"', challenge))
        realm = params.get("realm")
        if not realm:
            raise Reject(f"registry sent no token realm for {repo}")
        query = {"scope": f"repository:{repo}:pull"}
        if "service" in params:
            query["service"] = params["service"]
        with self._open(f"{realm}?{urllib.parse.urlencode(query)}", timeout=60) as resp:
            body = json.load(resp)
        return body.get("token") or body.get("access_token") or ""

    def get(self, host: str, repo: str, path: str, accept: str = "") -> tuple[bytes, dict]:
        url = f"https://{host}/v2/{repo}/{path}"
        for _ in range(2):
            headers = {"Accept": accept} if accept else {}
            if repo in self._tokens:
                headers["Authorization"] = f"Bearer {self._tokens[repo]}"
            try:
                with self._open(urllib.request.Request(url, headers=headers), timeout=120) as resp:
                    return resp.read(), dict(resp.headers)
            except urllib.error.HTTPError as exc:
                if exc.code == 401 and repo not in self._tokens:
                    self._tokens[repo] = self._token(exc.headers.get("WWW-Authenticate", ""), repo)
                    continue
                raise Reject(f"GET {url}: HTTP {exc.code}") from exc
        raise Reject(f"GET {url}: unauthorized")

    def tags(self, host: str, repo: str) -> list[str]:
        out, path = [], "tags/list?n=1000"
        while path:
            body, headers = self.get(host, repo, path)
            out.extend(json.loads(body).get("tags") or [])
            link = headers.get("Link") or headers.get("link") or ""
            m = re.search(r"<([^>]+)>", link)
            path = m.group(1).split(f"/v2/{repo}/", 1)[-1] if m else ""
        return out


# ── cosign ───────────────────────────────────────────────────────────────────

def run_cosign(args: list[str]) -> str:
    proc = subprocess.run(["cosign", *args], capture_output=True, text=True, check=False, timeout=300)
    if proc.returncode != 0:
        tail = (proc.stderr.strip().splitlines() or ["no output"])[-1]
        raise Reject(f"cosign {args[0]} failed: {tail}")
    return proc.stdout


def policy_args(signer: dict, issuer: str) -> list[str]:
    return ["--certificate-identity-regexp", signer["identityRegexp"],
            "--certificate-oidc-issuer", issuer,
            "--certificate-github-workflow-repository", signer["sourceRepository"],
            "--certificate-github-workflow-ref", signer["sourceRef"]]


def verified_receipt(ref: str, digest: str, signer: dict, config: dict,
                     cosign: Callable[[list[str]], str] = run_cosign) -> dict:
    """Check the signature and the receipt attestation; return the predicate."""
    policy = policy_args(signer, config["oidcIssuer"])
    cosign(["verify", ref, *policy, "--output", "json"])
    out = cosign(["verify-attestation", ref, "--type", config["receiptPredicateType"], *policy])
    for line in out.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            statement = json.loads(base64.b64decode(json.loads(line)["payload"]))
        except (ValueError, KeyError, TypeError) as exc:
            raise Reject(f"unreadable attestation: {exc}") from exc
        if statement.get("predicateType") != config["receiptPredicateType"]:
            continue
        subjects = {"sha256:" + (s.get("digest") or {}).get("sha256", "") for s in statement.get("subject") or []}
        if digest not in subjects:
            raise Reject("the receipt attestation names another image")
        return statement.get("predicate") or {}
    raise Reject("no receipt attestation")


# ── one image ────────────────────────────────────────────────────────────────

def inspect_image(registry: Registry, repository: str, tag: str) -> dict:
    """Read the manifest and config of repository:tag and check the contract."""
    host, _, repo = repository.partition("/")
    raw, _ = registry.get(host, repo, f"manifests/{tag}", MANIFEST_TYPE)
    digest = sha256(raw)
    manifest = json.loads(raw)
    if manifest.get("mediaType") != MANIFEST_TYPE:
        raise Reject(f"not an image manifest: {manifest.get('mediaType')}")
    cfg = manifest.get("config") or {}
    if cfg.get("mediaType") != CONFIG_TYPE:
        raise Reject(f"not an installer image: config is {cfg.get('mediaType')}")
    layers = manifest.get("layers") or []
    if not layers or any(layer.get("mediaType") != CHUNK_TYPE for layer in layers):
        raise Reject("a layer is not an installer chunk")
    blob, _ = registry.get(host, repo, f"blobs/{cfg.get('digest')}")
    if sha256(blob) != cfg.get("digest"):
        raise Reject("config blob does not hash to its digest")
    conf = json.loads(blob)
    size, raw_sha = conf.get("totalSize"), conf.get("sha256")
    if conf.get("schemaVersion") != 1 or not isinstance(size, int) or isinstance(size, bool) or size <= 0:
        raise Reject("config has no valid schemaVersion/totalSize")
    if not DIGEST_RE.match(str(raw_sha)):
        raise Reject("config has no raw sha256")
    chunks = conf.get("chunks") or []
    if len(chunks) != len(layers) or sum(c.get("length", 0) for c in chunks) != size:
        raise Reject("chunk table does not tile the image")
    ann = manifest.get("annotations") or {}
    if not DIGEST_RE.match(str(ann.get(ANN_RECEIPT))):
        raise Reject(f"manifest has no {ANN_RECEIPT}")
    return {"digest": digest, "sha256": raw_sha, "sizeBytes": size,
            "cell": ann.get(ANN_CELL) or "", "baseImage": ann.get(ANN_BASE) or "",
            "receiptDigest": ann[ANN_RECEIPT]}


def check_receipt(image: dict, predicate: dict) -> None:
    if predicate.get("receiptDigest") != image["receiptDigest"]:
        raise Reject("attested receiptDigest differs from the manifest annotation")
    receipt = predicate.get("receipt") or {}
    if receipt.get("cell") != image["cell"]:
        raise Reject(f"receipt is for cell {receipt.get('cell')!r}")
    medium = receipt.get("medium") or {}
    if medium.get("sha256") != image["sha256"] or medium.get("size") != image["sizeBytes"]:
        raise Reject("receipt qualified other bytes than the config describes")
    lanes = receipt.get("lanes") or {}
    stages = [s for lane in lanes.values() for s in (lane or [])]
    if not stages or any(s.get("status") != "pass" for s in stages):
        raise Reject("receipt records a stage that did not pass")


def newest_per_cell(tags: list[str], pattern: str) -> dict[str, list[str]]:
    """Dated tags per cell tag, newest first."""
    rx = re.compile(pattern)
    by_cell: dict[str, list[tuple[str, str]]] = {}
    for tag in tags:
        m = rx.match(tag)
        if m:
            by_cell.setdefault(m.group("cellTag"), []).append((m.group("date"), tag))
    return {cell: [t for _, t in sorted(found, reverse=True)] for cell, found in by_cell.items()}


def resolve(config: dict, registry: Registry, cosign: Callable[[list[str]], str],
            log: Callable[[str], None]) -> dict[str, dict]:
    """cell -> pin for the newest verified image of each cell."""
    pins: dict[str, dict] = {}
    for repository, signer in sorted(config["repositories"].items()):
        host, _, repo = repository.partition("/")
        try:
            tags = registry.tags(host, repo)
        except Reject as exc:
            log(f"{repository}: no tags ({exc})")
            continue
        for cell_tag, candidates in sorted(newest_per_cell(tags, config["tagPattern"]).items()):
            for tag in candidates:
                try:
                    image = inspect_image(registry, repository, tag)
                    if image["cell"].replace(":", "-") != cell_tag:
                        raise Reject(f"tag names {cell_tag} but the image is cell {image['cell']!r}")
                    predicate = verified_receipt(f"{repository}@{image['digest']}", image["digest"],
                                                 signer, config, cosign)
                    check_receipt(image, predicate)
                except Reject as exc:
                    log(f"{repository}:{tag}: skipped: {exc}")
                    continue
                if image["cell"] in pins:
                    log(f"{repository}:{tag}: cell {image['cell']} already pinned from another repository")
                    break
                pins[image["cell"]] = {
                    "baseImage": image["baseImage"],
                    "pin": {
                        "ref": f"{repository}:{tag}",
                        "manifestDigest": image["digest"],
                        "sha256": image["sha256"],
                        "sizeBytes": image["sizeBytes"],
                        "receiptDigest": image["receiptDigest"],
                        "cosignIdentity": signer["identity"],
                    },
                }
                log(f"{repository}:{tag}: verified {image['digest']}")
                break
    return pins


def apply(doc: dict, pins: dict[str, dict], platform: str, log: Callable[[str], None]) -> dict:
    """Set or clear each target's installer pin and reseal snapshotDigest."""
    targets = doc["targets"]
    used = set()
    for entry in targets:
        t = entry.get("target") or {}
        cell = f"{t.get('variant')}:{t.get('flavor')}"
        found = pins.get(cell) if t.get("platform") == platform else None
        ref = (entry.get("publication") or {}).get("ref")
        if found and found["baseImage"] and found["baseImage"] != ref:
            log(f"{entry.get('targetKey')}: not pinned: medium built from {found['baseImage']}, target publishes {ref}")
            found = None
        if found:
            entry["installer"] = dict(found["pin"])
            used.add(cell)
        elif "installer" in entry:
            log(f"{entry.get('targetKey')}: pin removed (no verified installer image)")
            del entry["installer"]
    for cell in sorted(set(pins) - used):
        log(f"{cell}: verified image has no {platform} catalog target")
    doc["snapshotDigest"] = snapshot_digest(targets)
    return doc


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("snapshot", type=Path)
    ap.add_argument("-o", "--output", type=Path)
    ap.add_argument("--config", type=Path, default=CONFIG)
    args = ap.parse_args(argv)
    config = json.loads(args.config.read_text(encoding="utf-8"))
    doc = json.loads(args.snapshot.read_text(encoding="utf-8"))
    log = lambda msg: print(f"pin-installer-images: {msg}", file=sys.stderr)  # noqa: E731
    pins = resolve(config, Registry(), run_cosign, log)
    apply(doc, pins, config["platform"], log)
    out = args.output or args.snapshot
    out.write_text(json.dumps(doc, indent=2, sort_keys=True, ensure_ascii=True) + "\n", encoding="utf-8")
    pinned = sum(1 for e in doc["targets"] if "installer" in e)
    print(f"pinned {pinned} targets from {len(pins)} verified cells, snapshot {doc['snapshotDigest']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
