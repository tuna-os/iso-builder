#!/usr/bin/env bash
# Re-vendor the bundled noVNC tree from the release pinned in
# native/vncviewer/assets/vendor.json.
#
# The manifest is the source of truth for the upstream repository, release,
# commit, and copied paths. This script verifies the fetched commit, replaces
# only the listed paths, regenerates VENDORED_VERSION, and records the
# SHA-256 of every vendored file in the manifest so a later test can detect a
# silent edit to the vendored tree.
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly script_dir
readonly assets_dir="$script_dir/assets"
readonly manifest="$assets_dir/vendor.json"

if [[ ! -f "$manifest" ]]; then
    printf 'vendor manifest not found: %s\n' "$manifest" >&2
    exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
    printf 'python3 is required to read %s\n' "$manifest" >&2
    exit 1
fi

# Read and validate the pin. Python exits non-zero on malformed JSON or an
# unsafe path, and the read below inherits that failure through set -e.
read -r name version repository commit version_file < <(
    python3 - "$manifest" <<'PY'
import json
import re
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    manifest = json.load(handle)

assert manifest.get("schemaVersion") == 1, "schemaVersion must be 1"
for field in ("name", "version", "repository", "commit", "license", "versionFile"):
    value = manifest.get(field)
    assert isinstance(value, str) and value, f"{field} must be a non-empty string"
    assert not re.search(r"\s", value), f"{field} must not contain whitespace"
assert re.fullmatch(r"[0-9a-f]{40}", manifest["commit"]), "commit must be a full SHA-1"
assert manifest["repository"].startswith("https://"), "repository must be an HTTPS URL"

for entry in manifest.get("paths", []):
    assert entry.get("kind") in ("file", "directory"), f"bad path kind: {entry}"
    for field in ("source", "destination"):
        path = entry.get(field)
        assert isinstance(path, str) and path, f"path {field} must be non-empty"
        assert not path.startswith("/") and not re.search(r"(^|/)\.\.(/|$)", path), \
            f"unsafe path: {path}"
        assert not re.search(r"\s", path), f"path must not contain whitespace: {path}"
assert manifest["paths"], "paths must list the vendored files"
assert len({entry["destination"] for entry in manifest["paths"]}) == len(manifest["paths"]), \
    "path destinations must be unique"
assert not re.search(r"\s", manifest["versionFile"]), "versionFile must not contain whitespace"
assert manifest["versionFile"] not in {entry["destination"] for entry in manifest["paths"]}, \
    "versionFile must not be one of the copied paths"

print("\t".join(manifest[field] for field in
                 ("name", "version", "repository", "commit", "versionFile")))
PY
)
readonly name version repository commit version_file

path_entries=()
path_count=0
while IFS= read -r entry; do
    path_entries+=("$entry")
    path_count=$((path_count + 1))
done < <(
    python3 - "$manifest" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    manifest = json.load(handle)
for entry in manifest["paths"]:
    print("\t".join((entry["kind"], entry["source"], entry["destination"])))
PY
)
if ((path_count == 0)); then
    printf 'vendor manifest lists no paths: %s\n' "$manifest" >&2
    exit 1
fi

temporary_dir="$(mktemp -d)"
readonly temporary_dir
trap 'rm -rf -- "$temporary_dir"' EXIT

readonly checkout_dir="$temporary_dir/repository"
readonly source_dir="$temporary_dir/source"

git init --quiet "$checkout_dir"
git -C "$checkout_dir" remote add origin "$repository"
git -C "$checkout_dir" fetch --quiet --depth=1 origin "$commit"
if [[ "$(git -C "$checkout_dir" rev-parse 'FETCH_HEAD^{commit}')" != "$commit" ]]; then
    printf 'fetched commit does not match pinned commit %s\n' "$commit" >&2
    exit 1
fi

mkdir "$source_dir"
source_paths=()
while IFS= read -r path; do
    source_paths+=("$path")
done < <(
    python3 - "$manifest" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    manifest = json.load(handle)
for entry in manifest["paths"]:
    print(entry["source"])
PY
)
git -C "$checkout_dir" archive --format=tar "$commit" -- "${source_paths[@]}" |
    tar -xf - -C "$source_dir"

# Remove every destination before copying, so a path that changes kind or
# disappears upstream cannot leave stale files behind.
for entry in "${path_entries[@]}"; do
    IFS=$'\t' read -r _kind _source destination <<<"$entry"
    rm -rf -- "${assets_dir:?}/$destination"
done

for entry in "${path_entries[@]}"; do
    IFS=$'\t' read -r kind source destination <<<"$entry"
    if [[ "$kind" == directory ]]; then
        mkdir -p -- "$assets_dir/$destination"
        cp -a "$source_dir/$source/." "$assets_dir/$destination/"
    else
        mkdir -p -- "$(dirname -- "$assets_dir/$destination")"
        cp -a "$source_dir/$source" "$assets_dir/$destination"
    fi
done

cat >"$assets_dir/$version_file" <<EOF
noVNC version: $version
Source: $repository
Commit: $commit
EOF

# Record content hashes for the complete vendored payload, including the
# generated version marker. vendor.json itself is the manifest, not payload.
python3 - "$manifest" "$assets_dir" "$version_file" <<'PY'
import hashlib
import json
from pathlib import Path
import sys

manifest_path = Path(sys.argv[1])
assets_dir = Path(sys.argv[2])
version_file = sys.argv[3]
with manifest_path.open(encoding="utf-8") as handle:
    manifest = json.load(handle)

files = {}
for path in sorted(assets_dir.rglob("*")):
    if path.is_symlink():
        raise SystemExit(f"vendored tree must not contain symlinks: {path}")
    if not path.is_file():
        continue
    relative = path.relative_to(assets_dir).as_posix()
    if relative in (manifest_path.name, version_file):
        continue
    files[relative] = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
manifest["files"] = files

with manifest_path.open("w", encoding="utf-8") as handle:
    json.dump(manifest, handle, indent=2, sort_keys=False)
    handle.write("\n")
PY

printf 'Updated %s %s (%s) in %s\n' "$name" "$version" "$commit" "$assets_dir"
printf 'Vendored file hashes recorded in %s: %s\n' "$manifest" \
    "$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["files"]))' "$manifest")"