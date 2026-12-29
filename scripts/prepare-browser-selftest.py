#!/usr/bin/env python3
"""Derive strict guest-test inputs only from a round-tripped browser ISO and receipts.

This checks consistency, not authentication, and does not qualify a target.
Missing media identities fail closed; diagnostic builds remain unqualified.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import subprocess
import struct
import sys
import tempfile
import time

SHA40 = re.compile(r"^[0-9a-f]{40}$")
PLATFORM = re.compile(r"^linux/(amd64(?:/v2)?|arm64)$")
BROWSER = re.compile(r"^(HeadlessChrome|Chrome)/([1-9][0-9]*(?:\.[0-9]+)+)$")
GIB = 1024 ** 3
MAX_DIAGNOSTIC_CHARS = 512
MAX_DIAGNOSTIC_PAYLOADS = 32
MAX_SQUASHFS_PROBE_OUTPUT_BYTES = 64 * 1024
MAX_EXTRACTOR_OUTPUT_BYTES = 256 * 1024
# The extractor copies every live payload out of the ISO, including the
# multi-GB root: 60 s was enough for 7-8 GB ISOs but not for grouper:gnome's
# 9.8 GB (run 42344548015: "ISO payload extractor did not complete"). The
# calling CI step has its own 25-minute bound.
ISO_EXTRACTOR_TIMEOUT_SECONDS = 600
SQUASHFS_PROBE_TIMEOUT_SECONDS = 30


class InputError(ValueError):
    pass



EDITIONS_PATH = Path(__file__).resolve().parents[1] / "e2e/editions.json"


def edition_slugs(variant: str, flavor: str, editions: list | None = None) -> set[str]:
    """Slugs a <variant>:<flavor> target may carry: <variant>-<flavor>, plus the
    slug e2e/editions.json declares for that exact ref. Some refs need a shorter
    slug to keep the strict harness socket path under the 107-byte limit
    (bonito-rawhide:gnome-hwe is bonito-rawhide-hwe); the gate in
    e2e/tests/diagnostic-gate.js accepts the same set."""
    if editions is None:
        try:
            editions = json.loads(EDITIONS_PATH.read_text())
        except (OSError, json.JSONDecodeError):
            editions = []
    ref = f"{variant}:{flavor}"
    declared = {e["slug"] for e in editions
                if isinstance(e, dict) and e.get("ref") == ref and isinstance(e.get("slug"), str)}
    return {f"{variant}-{flavor}"} | declared


def require(condition: bool, message: str) -> None:
    if not condition:
        raise InputError(message)


def require_digest(value, label: str) -> str:
    require(isinstance(value, str) and re.fullmatch(r"sha256:[0-9a-fA-F]{64}", value) is not None,
            f"{label} is missing or is not sha256:<64 hex>")
    return value.lower()


def json_file(path: str | Path, label: str) -> dict:
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise InputError(f"cannot read {label}: {exc}") from exc
    require(isinstance(value, dict), f"{label} must be a JSON object")
    return value


def bounded_diagnostic_text(value: str | bytes | None) -> str:
    if value is None:
        return ""
    text = value.decode("utf-8", "replace") if isinstance(value, bytes) else str(value)
    text = " ".join("".join(char if char.isprintable() else " " for char in text).split())
    if len(text) > MAX_DIAGNOSTIC_CHARS:
        return text[:MAX_DIAGNOSTIC_CHARS] + "...[truncated]"
    return text


def write_extraction_diagnostics(path: str | Path, report: dict) -> None:
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f".{destination.name}.tmp")
    temporary.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    temporary.replace(destination)


def terminate_process_group(process: subprocess.Popen) -> None:
    try:
        if os.name == "posix":
            os.killpg(process.pid, signal.SIGKILL)
        elif process.poll() is None:
            process.kill()
    except ProcessLookupError:
        pass


def run_bounded_command(command: list[str], timeout: float, output_limit: int):
    process = None
    completed = False
    selector = selectors.DefaultSelector()
    captured = {"stdout": bytearray(), "stderr": bytearray()}
    failure = None
    try:
        options = {"stdout": subprocess.PIPE, "stderr": subprocess.PIPE}
        if os.name == "posix":
            options["start_new_session"] = True
        process = subprocess.Popen(command, **options)
        for name, stream in (("stdout", process.stdout), ("stderr", process.stderr)):
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, selectors.EVENT_READ, name)

        deadline = time.monotonic() + timeout
        while selector.get_map():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                failure = "timeout"
                break
            ready = selector.select(remaining)
            if not ready:
                failure = "timeout"
                break
            for key, _ in ready:
                try:
                    chunk = os.read(key.fd, 8192)
                except BlockingIOError:
                    continue
                if not chunk:
                    selector.unregister(key.fileobj)
                    key.fileobj.close()
                    continue
                output = captured[key.data]
                room = output_limit - len(output)
                if len(chunk) > room:
                    if room > 0:
                        output.extend(chunk[:room])
                    failure = "output-limit"
                    break
                output.extend(chunk)
            if failure is not None:
                break

        if failure is None:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                failure = "timeout"
            else:
                try:
                    returncode = process.wait(timeout=remaining)
                except subprocess.TimeoutExpired:
                    failure = "timeout"
        if failure is not None:
            terminate_process_group(process)
            process.wait()
            return None, {"status": failure,
                          "detail": bounded_diagnostic_text(bytes(captured["stderr"]))}

        stdout = bytes(captured["stdout"]).decode("utf-8", "replace")
        stderr = bytes(captured["stderr"]).decode("utf-8", "replace")
        result = subprocess.CompletedProcess(command, returncode, stdout, stderr)
        completed = True
        return result, None
    except OSError as exc:
        return None, {"status": "unavailable", "detail": bounded_diagnostic_text(str(exc))}
    finally:
        selector.close()
        if process is not None:
            if not completed:
                terminate_process_group(process)
            if process.poll() is None:
                process.wait()
            for stream in (process.stdout, process.stderr):
                if stream is not None and not stream.closed:
                    stream.close()

def run_squashfs_probe(arguments: list[str]):
    result, diagnostic = run_bounded_command(
        ["unsquashfs", *arguments], SQUASHFS_PROBE_TIMEOUT_SECONDS,
        MAX_SQUASHFS_PROBE_OUTPUT_BYTES,
    )
    if result is None:
        return None, diagnostic
    probe = {"status": "ok" if result.returncode == 0 else "error", "exitCode": result.returncode}
    if result.returncode != 0 and result.stderr:
        probe["stderr"] = bounded_diagnostic_text(result.stderr)
    return result, probe

def parse_source_receipt(value: dict) -> dict:
    fields = ("base_image", "base_digest", "overlay_digest", "engine_digest", "platform")
    require(all(isinstance(value.get(key), str) and value[key] == value[key].strip()
                and value[key] and value[key].lower() != "unknown"
                and not any(ord(c) < 32 or ord(c) == 127 or c.isspace() for c in value[key])
                for key in fields), "live-source.json has missing or invalid identity fields")
    source = require_digest(value["base_digest"], "live-source base_digest")
    overlay = require_digest(value["overlay_digest"], "live-source overlay_digest")
    engine = require_digest(value["engine_digest"], "live-source engine_digest")
    # Existing media receipts treat base_image (a reference) and base_digest
    # (the immutable identity) as separate fields; preserve that contract.
    require(PLATFORM.fullmatch(value["platform"]) is not None,
            "live-source platform is unsupported")
    return {"sourceRef": value["base_image"], "source": source, "overlay": overlay,
            "engine": engine, "platform": value["platform"]}


def parse_installer_receipt(text: str) -> str:
    fields: dict[str, str] = {}
    for line in text.splitlines():
        key, sep, value = line.partition("=")
        if sep and key in {"INSTALLER_BUNDLE_SHA256", "INSTALLER_REVISION"}:
            require(key not in fields, f"installer receipt repeats {key}")
            fields[key] = value
    bundle = fields.get("INSTALLER_BUNDLE_SHA256", "")
    revision = fields.get("INSTALLER_REVISION", "")
    candidate = (bundle if re.fullmatch(r"[0-9a-fA-F]{64}", bundle)
                 else revision if re.fullmatch(r"[0-9a-fA-F]{64}", revision) else "")
    require(candidate, "ISO lacks a valid live-installer-info bundle hash or deployed commit")
    return "sha256:" + candidate.lower()


EROFS_MAGIC = 0xE0F5E1E2
RECEIPT_LIMIT = 1024 * 1024


def is_erofs(payload: str | Path) -> bool:
    with open(payload, "rb") as stream:
        stream.seek(1024)
        head = stream.read(4)
    return len(head) == 4 and struct.unpack("<I", head)[0] == EROFS_MAGIC


# ISO inventories also list *.img files that are not live roots: the El Torito
# ESP image (FAT) and the initramfs (cpio, usually compressed). They cannot hold
# a mountable live filesystem, so a recognised one is recorded and skipped.
# Anything else that is neither SquashFS nor EROFS stays unreadable and fatal,
# so a junk payload still cannot sit beside a valid one.
INITRAMFS_MAGICS = {
    b"070701": "cpio", b"070702": "cpio", b"\x1f\x8b": "gzip", b"\x28\xb5\x2f\xfd": "zstd",
    b"\xfd7zXZ\x00": "xz", b"\x04\x22\x4d\x18": "lz4", b"BZh": "bzip2",
}


def boot_image_kind(payload: str | Path) -> str | None:
    """'fat' for an ESP image, a compression/cpio name for an initramfs, else None."""
    with open(payload, "rb") as stream:
        head = stream.read(512)
    if len(head) == 512 and head[510:512] == b"\x55\xaa" and (
            head[54:57] == b"FAT" or head[82:85] == b"FAT"):
        return "fat"
    for magic, kind in INITRAMFS_MAGICS.items():
        if head.startswith(magic):
            return kind
    return None


@contextmanager
def erofs_reader(payload: str | Path):
    """Yield (lookup, entries, inode, mode_of) for an uncompressed EROFS image.

    lookup(member) returns (mode, length, data) or None; entries(data) yields
    the (name, nid) pairs of a directory's data. Symlinks are never followed.
    """
    with open(payload, "rb") as stream:
        size = os.fstat(stream.fileno()).st_size

        def read(offset: int, length: int) -> bytes:
            require(0 <= offset and length >= 0 and offset + length <= size,
                    "EROFS payload reference is out of bounds")
            stream.seek(offset)
            return stream.read(length)

        sb = read(1024, 128)
        require(struct.unpack_from("<I", sb, 0)[0] == EROFS_MAGIC, "payload is not EROFS")
        blkszbits, root_nid = sb[12], struct.unpack_from("<H", sb, 14)[0]
        require(9 <= blkszbits <= 16, "EROFS block size is unsupported")
        block = 1 << blkszbits
        meta = struct.unpack_from("<I", sb, 40)[0] * block

        def inode(nid: int) -> tuple[int, int, bytes]:
            base = meta + nid * 32
            fmt = struct.unpack_from("<H", read(base, 2))[0]
            extended, layout = fmt & 1, (fmt >> 1) & 7
            raw = read(base, 64 if extended else 32)
            xattr_count, mode = struct.unpack_from("<HH", raw, 2)
            length = struct.unpack_from("<Q" if extended else "<I", raw, 8)[0]
            blkaddr = struct.unpack_from("<I", raw, 16)[0]
            require(length <= size, "EROFS inode size is out of bounds")
            xattrs = 12 + (xattr_count - 1) * 4 if xattr_count else 0
            if layout == 0:  # FLAT_PLAIN
                return mode, length, read(blkaddr * block, length)
            require(layout == 2, "EROFS payload uses an unsupported data layout")
            full = length - length % block  # FLAT_INLINE: whole blocks, then inline tail
            tail = read(base + len(raw) + xattrs, length - full)
            return mode, length, (read(blkaddr * block, full) if full else b"") + tail

        def entries(data: bytes):
            for start in range(0, len(data), block):
                chunk = data[start:start + block]
                count = struct.unpack_from("<H", chunk, 8)[0] // 12
                require(count > 0 and count * 12 <= len(chunk), "EROFS directory block is malformed")
                for entry in range(count):
                    child, nameoff = struct.unpack_from("<QH", chunk, entry * 12)
                    end = (struct.unpack_from("<H", chunk, (entry + 1) * 12 + 8)[0]
                           if entry + 1 < count else len(chunk))
                    require(nameoff <= end <= len(chunk), "EROFS directory entry is malformed")
                    yield chunk[nameoff:end].split(b"\0", 1)[0].decode("utf-8", "replace"), child

        def mode_of(nid: int) -> int:
            return struct.unpack("<H", read(meta + nid * 32 + 4, 2))[0]

        def lookup(member: str):
            nid = root_nid
            for name in member.strip("/").split("/"):
                mode, _, data = inode(nid)
                require(mode & 0o170000 == 0o040000, "EROFS receipt path crosses a non-directory")
                nid = next((child for found, child in entries(data) if found == name), None)
                if nid is None:
                    return None
            return inode(nid)

        yield lookup, entries, inode, mode_of


def erofs_cat(payload: str | Path, member: str) -> bytes | None:
    """Return one regular file from an uncompressed EROFS image, or None if absent.

    The browser engine (tacklebox purefs.WriteErofs) writes its live root as
    EROFS, which unsquashfs cannot read and erofs-utils 1.7 cannot cat. Only
    the plain/inline layouts that writer emits are accepted; anything else
    fails closed rather than being guessed at.
    """
    with erofs_reader(payload) as (lookup, *_):
        node = lookup(member)
        if node is None:
            return None
        mode, length, data = node
        require(mode & 0o170000 == 0o100000, f"EROFS {member} is not a regular file")
        require(length <= RECEIPT_LIMIT, f"EROFS {member} is too large")
        return data


# Where an installer can get its catalog: the host configuration, and whatever
# the installer Flatpak bundles. These are reported, never gated on.
HOST_CATALOGS = ("etc/bootc-installer/recipe.json", "etc/bootc-installer/images.json")
FLATPAK_APPS = "var/lib/flatpak/app"
MAX_CATALOG_DIRECTORIES = 4000
MAX_CATALOG_FILES = 8
MAX_CATALOG_ENTRIES = 32


def erofs_catalog_files(payload: str | Path) -> list[tuple[str, bytes]]:
    """The installer catalog files of an EROFS live root as (path, bytes)."""
    found: list[tuple[str, bytes]] = []
    with erofs_reader(payload) as (lookup, entries, inode, mode_of):
        def is_dir(node) -> bool:
            return node is not None and node[0] & 0o170000 == 0o040000

        def add(path: str, node) -> None:
            if (node is not None and node[0] & 0o170000 == 0o100000
                    and node[1] <= RECEIPT_LIMIT and len(found) < MAX_CATALOG_FILES):
                found.append((path, node[2]))

        def child_of(member: str):
            # lookup() refuses to cross a non-directory, so check each parent.
            parent = member.rsplit("/", 1)[0]
            parts = parent.split("/")
            for depth in range(1, len(parts) + 1):
                if not is_dir(lookup("/".join(parts[:depth]))):
                    return None
            return lookup(member)

        for member in HOST_CATALOGS:
            add(member, child_of(member))
        apps = child_of(FLATPAK_APPS)
        if not is_dir(apps):
            return found
        queue = [(f"{FLATPAK_APPS}/{name}", nid) for name, nid in entries(apps[2])
                 if "installer" in name.lower()]
        for visited, (path, nid) in enumerate(queue):  # grows as it is walked
            if visited >= MAX_CATALOG_DIRECTORIES:
                break
            node = inode(nid)
            if not is_dir(node):
                continue
            for name, child in entries(node[2]):
                if name == "images.json":
                    add(f"{path}/{name}", inode(child))
                elif name not in {".", ".."} and mode_of(child) & 0o170000 == 0o040000:
                    queue.append((f"{path}/{name}", child))
    return found


def catalog_entries(document, source_ref: str) -> list[dict]:
    """Catalog objects that name a filesystem or the media's source image."""
    tail = source_ref.rsplit("/", 1)[-1].split("@")[0]
    result: list[dict] = []

    def walk(node, at: str, depth: int) -> None:
        if depth > 16:
            return
        if isinstance(node, list):
            for index, item in enumerate(node):
                walk(item, f"{at}[{index}]", depth + 1)
        if not isinstance(node, dict):
            return
        matches = bool(tail) and any(
            isinstance(value, str) and (value.split("@")[0] == tail
                                        or value.split("@")[0].endswith("/" + tail))
            for value in node.values())
        if matches or "filesystem" in node or "default_filesystem" in node:
            result.append({"at": at, "matchesSource": matches, **{
                key: bounded_diagnostic_text(str(node[key])) if key in node else None
                for key in ("filesystem", "default_filesystem")}})
        for key, value in node.items():
            walk(value, f"{at}.{bounded_diagnostic_text(key)}", depth + 1)

    walk(document, "$", 0)
    result.sort(key=lambda entry: not entry["matchesSource"])
    return result[:MAX_CATALOG_ENTRIES]


def describe_catalogs(files: list[tuple[str, bytes]], source_ref: str) -> list[dict]:
    described = []
    for path, data in files:
        record = {"file": bounded_diagnostic_text(path)}
        try:
            record["entries"] = catalog_entries(json.loads(data.decode("utf-8")), source_ref)
        except (UnicodeError, ValueError, RecursionError) as exc:
            record["error"] = bounded_diagnostic_text(str(exc))
        described.append(record)
    return described


def installer_receipt_fields(text: str) -> dict:
    """Every KEY=VALUE of live-installer-info, bounded, for the run log."""
    fields = {}
    for line in text.splitlines():
        key, sep, value = line.partition("=")
        if sep and re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", key) and len(fields) < 32:
            fields[key] = bounded_diagnostic_text(value)
    return fields


def print_installer_facts(report: dict, source_ref: str) -> None:
    for key, value in report.get("installerReceipt", {}).items():
        print(f"installer receipt: {key}={value}")
    if "installerCatalog" in report and not report["installerCatalog"]:
        print("installer catalog: no catalog file found in the live root")
    for record in report.get("installerCatalog", []):
        name = record["file"]
        if "error" in record:
            print(f"installer catalog {name}: unreadable: {record['error']}")
        elif not record["entries"]:
            print(f"installer catalog {name}: no filesystem keys and no entry for the source image")
        for entry in record.get("entries", []):
            match = f" (matches {source_ref})" if entry["matchesSource"] else ""
            values = " ".join(f"{key}={'absent' if entry[key] is None else entry[key]}"
                              for key in ("filesystem", "default_filesystem"))
            print(f"installer catalog {name} {entry['at']}{match}: {values}")


def cat_payload_member(payload: str | Path, member: str) -> str | None:
    """Return one receipt member of an EROFS live root as text, or None if absent."""
    require(is_erofs(payload), f"{Path(payload).name} is not an EROFS live root")
    data = erofs_cat(payload, member)
    if data is None:
        return None
    try:
        return data.decode()
    except UnicodeDecodeError as exc:
        raise InputError(f"embedded {member} is not UTF-8") from exc


RECEIPT_MEMBERS = ("etc/tunaos/live-source.json", "etc/tunaos/live-installer-info")


def read_erofs_receipts(path: Path, record: dict, found: dict) -> bool:
    """Read the receipt members of an EROFS payload. False means it is unreadable."""
    record["filesystem"] = {"status": "ok", "type": "erofs"}
    readable = True
    for member in RECEIPT_MEMBERS:
        text = cat_payload_member(path, member)
        if text is None:
            record["members"][member] = {"status": "absent", "exitCode": 0}
        elif not text:
            record["members"][member] = {"status": "empty", "exitCode": 0, "bytes": 0}
            readable = False
        else:
            record["members"][member] = {
                "status": "present", "exitCode": 0, "bytes": len(text.encode("utf-8")),
            }
            found[member].append(text)
    return readable


def read_squashfs_receipts(path: Path, record: dict, found: dict) -> bool:
    """Read the receipt members of a SquashFS payload with bounded unsquashfs probes.

    False means the payload, or one of its members, could not be read. A probe
    that does not finish raises, because its result is unknown.
    """
    format_result, format_probe = run_squashfs_probe(["-s", str(path)])
    if format_result is not None:
        format_probe["summary"] = bounded_diagnostic_text(format_result.stdout or format_result.stderr)
    record["filesystem"] = format_probe
    if format_result is None:
        raise InputError(f"SquashFS format probe did not complete for {path.name}")
    if format_result.returncode != 0:
        return False

    readable = True
    for member in RECEIPT_MEMBERS:
        listing, member_probe = run_squashfs_probe(
            ["-ls", "-no-progress", "-no-wildcards", "-strict-errors", str(path), member],
        )
        if listing is None:
            record["members"][member] = member_probe
            raise InputError(f"receipt member probe did not complete for {member} in {path.name}")
        if listing.returncode != 0:
            record["members"][member] = member_probe
            readable = False
            continue
        if f"squashfs-root/{member}" not in listing.stdout.splitlines():
            record["members"][member] = {"status": "absent", "exitCode": 0}
            continue
        result, member_probe = run_squashfs_probe(["-cat", str(path), member])
        if result is None:
            record["members"][member] = member_probe
            raise InputError(f"receipt member probe did not complete for {member} in {path.name}")
        if result.returncode != 0:
            record["members"][member] = member_probe
            readable = False
        elif not result.stdout:
            record["members"][member] = {"status": "empty", "exitCode": 0, "bytes": 0}
            readable = False
        else:
            record["members"][member] = {
                "status": "present", "exitCode": 0, "bytes": len(result.stdout.encode("utf-8")),
            }
            found[member].append(result.stdout)
    return readable


def extract_media_receipts(
    iso: str | Path, extractor: str | Path, destination: str | Path,
    diagnostics: dict | None = None,
) -> tuple[dict, str]:
    report = diagnostics if diagnostics is not None else {}
    report["payloads"] = []
    result, extractor_diagnostic = run_bounded_command(
        [sys.executable, str(extractor), str(iso), str(destination)],
        ISO_EXTRACTOR_TIMEOUT_SECONDS, MAX_EXTRACTOR_OUTPUT_BYTES,
    )
    if result is None:
        report["extractor"] = extractor_diagnostic
        raise InputError("ISO payload extractor did not complete")
    if result.returncode != 0:
        report["extractor"] = {
            "status": "error", "exitCode": result.returncode,
            "stderr": bounded_diagnostic_text(result.stderr),
        }
        raise InputError(f"ISO payload extractor failed with exit {result.returncode}")

    root = Path(destination).resolve()
    payload_lines = result.stdout.splitlines()
    report["extractor"] = {"status": "ok", "payloadCount": len(payload_lines)}
    report["payloadsTruncated"] = len(payload_lines) > MAX_DIAGNOSTIC_PAYLOADS
    if not payload_lines:
        raise InputError("ISO contains no live filesystem payloads")
    require(len(payload_lines) <= MAX_DIAGNOSTIC_PAYLOADS,
            "ISO has too many live filesystem payloads to inspect safely")

    found = {member: [] for member in RECEIPT_MEMBERS}
    unreadable = []
    catalog_files: list[tuple[str, bytes]] = []
    for line in payload_lines:
        raw_path = Path(line)
        record = {
            "path": bounded_diagnostic_text(raw_path.name),
            "sizeBytes": None,
            "filesystem": {"status": "not-probed"},
            "members": {},
        }
        report["payloads"].append(record)
        if raw_path.parent.resolve() != root or raw_path.is_symlink():
            record["status"] = "rejected"
            record["error"] = "payload path is outside the private extraction directory or is a symlink"
            raise InputError("ISO extractor returned an unsafe payload path")
        path = raw_path.resolve()
        if path.parent != root or not path.is_file():
            record["status"] = "rejected"
            record["error"] = "payload is not a regular file in the private extraction directory"
            raise InputError("ISO extractor returned a non-regular payload")
        record["sizeBytes"] = path.stat().st_size
        with open(path, "rb") as stream:
            record["headHex"] = stream.read(16).hex()
        if not is_erofs(path) and (kind := boot_image_kind(path)):
            record["filesystem"] = {"status": "boot-image", "kind": kind}
            continue
        reader = read_erofs_receipts if is_erofs(path) else read_squashfs_receipts
        if not reader(path, record, found):
            unreadable.append(path.name)
        if is_erofs(path):
            try:
                catalog_files.extend(erofs_catalog_files(path))
            except (InputError, OSError, struct.error) as exc:
                record["catalogError"] = bounded_diagnostic_text(str(exc))

    # Facts for whoever reads a failed run (#842), recorded before any
    # identity check so that a rejected ISO still reports them.
    sources, installers = (found[member] for member in RECEIPT_MEMBERS)
    if installers:
        report["installerReceipt"] = installer_receipt_fields(installers[0])
    try:
        report["sourceRef"] = bounded_diagnostic_text(str(json.loads(sources[0])["base_image"]))
    except (IndexError, KeyError, TypeError, ValueError):
        report["sourceRef"] = ""
    report["installerCatalog"] = describe_catalogs(catalog_files, report["sourceRef"])

    require(not unreadable, "ISO contains unreadable filesystem or receipt payloads")
    require(sources, "ISO has no embedded etc/tunaos/live-source.json receipt")
    raw_sources, sources_normalized = [], []
    for text in sources:
        try:
            value = json.loads(text)
        except json.JSONDecodeError as exc:
            raise InputError(f"embedded live-source.json is invalid JSON: {exc}") from exc
        require(isinstance(value, dict), "embedded live-source.json must be an object")
        raw_sources.append(value)
        sources_normalized.append(parse_source_receipt(value))
    require(all(item == sources_normalized[0] for item in sources_normalized[1:]),
            "ISO payloads disagree on live-source identity")
    require(installers, "ISO has no embedded etc/tunaos/live-installer-info receipt")
    installer_digests = [parse_installer_receipt(text) for text in installers]
    require(all(item == installer_digests[0] for item in installer_digests[1:]),
            "ISO payloads disagree on installer identity")
    return raw_sources[0], installer_digests[0]


def validate_inputs(*, iso: str | Path, measurements: dict, browser_evidence: dict,
                    artifact_manifest: dict, source_receipt: dict, installer_digest: str,
                    repository: str, run_id: str, run_attempt: str, source_sha: str,
                    artifact_id: str, artifact_name: str, variant: str, flavor: str,
                    slug: str, platform: str, install_mode: str = "plain",
                    diagnostic_unqualified: bool = False) -> tuple[dict, dict]:
    require(repository == "tuna-os/iso-builder", "producer repository is not tuna-os/iso-builder")
    require(run_id.isdigit() and int(run_id) > 0, "producer run id is invalid")
    require(run_attempt.isdigit() and int(run_attempt) > 0, "producer run attempt is invalid")
    require(SHA40.fullmatch(source_sha) is not None, "producer source SHA is invalid")
    require(artifact_id.isdigit() and int(artifact_id) > 0, "uploaded artifact id is invalid")
    require(slug in edition_slugs(variant, flavor), "target slug does not match variant and flavor")
    require(artifact_name == f"iso-{slug}-run{run_id}-a{run_attempt}",
            "artifact name does not bind target, run id and attempt")
    require(PLATFORM.fullmatch(platform) is not None, "matrix platform is unsupported")
    require(type(diagnostic_unqualified) is bool, "diagnostic-unqualified must be true or false")
    require(install_mode in {"plain", "luks", "both"}, "install mode must be plain, luks or both")
    require((install_mode == "luks") if diagnostic_unqualified else (install_mode in {"plain", "both"}),
            "diagnostic-unqualified requires luks; observed non-diagnostic tests require plain or both")
    qualification = "diagnostic-unqualified" if diagnostic_unqualified else "not-assessed"
    image = f"tuna-os/{variant}:{flavor}"

    require(measurements.get("schemaVersion") == 1 and
            measurements.get("kind") == "diagnostic-build-measurements",
            "browser measurements are not diagnostic-build-measurements v1")
    require(measurements.get("qualification") == qualification,
            "browser measurements qualification differs from diagnostic-unqualified context")
    diagnostic = measurements.get("diagnosticUnqualified")
    if diagnostic_unqualified:
        require(isinstance(diagnostic, dict) and
                diagnostic.get("label") == "diagnostic, unqualified build",
                "browser measurements lack the diagnostic-unqualified label")
        require(diagnostic.get("image") == image and diagnostic.get("platform") == platform,
                "browser measurement target differs from the requested matrix cell")
    else:
        require("diagnosticUnqualified" not in measurements,
                "non-diagnostic browser measurements contain a diagnosticUnqualified block")

    measured_iso = measurements.get("iso") or {}
    expected_iso = require_digest(measured_iso.get("sha256"), "browser ISO measurement")
    require(isinstance(measured_iso.get("sizeBytes"), int) and
            not isinstance(measured_iso.get("sizeBytes"), bool) and measured_iso["sizeBytes"] > 0,
            "browser ISO size is invalid")
    hasher, size = hashlib.sha256(), 0
    with open(iso, "rb") as stream:
        while block := stream.read(8 * 1024 * 1024):
            hasher.update(block)
            size += len(block)
    actual_iso = "sha256:" + hasher.hexdigest()
    require(actual_iso == expected_iso and size == measured_iso["sizeBytes"],
            "round-tripped ISO differs from browser-measured bytes")

    manifest = artifact_manifest
    require(manifest.get("kind") == "candidate-iso-artifact-manifest" and
            manifest.get("schemaVersion") == 1, "artifact manifest schema is invalid")
    require(manifest.get("qualification") == qualification,
            "artifact manifest qualification differs from diagnostic-unqualified context")
    require(manifest.get("slug") == slug, "artifact manifest target differs from the selected target")
    require(manifest.get("iso") == {"sha256": actual_iso, "sizeBytes": size},
            "artifact manifest does not bind the round-tripped ISO")
    producer = manifest.get("producer") or {}
    expected_producer = {"repository": repository, "runId": run_id,
                         "runAttempt": run_attempt, "sha": source_sha}
    require(all(producer.get(key) == value for key, value in expected_producer.items()),
            "artifact manifest producer differs from this run, attempt, repository or source SHA")
    expected_measurements = {key: measurements[key] for key in
                             ("iso", "loadedWasm", "browser", "phasesMs", "diagnosticUnqualified")
                             if key in measurements}
    require(manifest.get("measurements") == expected_measurements,
            "artifact manifest measurements differ from the browser evidence")

    loaded_wasm = measurements.get("loadedWasm") or {}
    loaded_wasm_digest = require_digest(loaded_wasm.get("sha256"), "loaded WASM measurement")
    require(isinstance(loaded_wasm.get("sizeBytes"), int) and
            not isinstance(loaded_wasm.get("sizeBytes"), bool) and loaded_wasm["sizeBytes"] > 0,
            "loaded WASM size is invalid")
    build = measurements.get("engineBuildResult")
    require(isinstance(build, dict), "browser measurements lack engineBuildResult")
    require(build.get("bytesWritten") == size, "engineBuildResult byte count differs from the ISO")
    observed = build.get("observedInputs") or {}
    measured_source = require_digest((observed.get("source") or {}).get("manifestDigest"),
                                     "observed source manifest")
    # The config the verified source manifest names. bootc's composefs
    # backend reports this, not the manifest digest, as the installed image.
    measured_source_config = require_digest(
        (((observed.get("source") or {}).get("config") or {}).get("descriptor") or {}).get("digest"),
        "observed source config")
    overlay_result = observed.get("overlay") or {}
    require(overlay_result.get("status") == "applied" and overlay_result.get("layersApplied") is True,
            "browser engine did not observe an applied live overlay")
    measured_overlay = require_digest(overlay_result.get("manifestDigest"), "observed overlay manifest")
    require(isinstance(overlay_result.get("baseAnnotationMatched"), bool),
            "browser engine did not report the overlay base-annotation comparison")
    source = parse_source_receipt(source_receipt)
    require(source["platform"] == platform, "media platform differs from the matrix target")
    require(measured_source == source["source"],
            "media source digest differs from the browser engine observation")
    require(measured_overlay == source["overlay"],
            "media overlay digest differs from the browser engine observation")
    # RFC 014: a browser build's engine is the WASM module the page loaded;
    # the receipt must name those bytes, not a native tacklebox or a label.
    require(source["engine"] == loaded_wasm_digest,
            "media engine digest differs from the loaded WASM measurement")
    require_digest(installer_digest, "ISO installer receipt")

    browser = measurements.get("browser") or {}
    browser_match = BROWSER.fullmatch(browser.get("product") or "")
    require(browser_match is not None and isinstance(browser.get("userAgent"), str)
            and browser["userAgent"].strip(),
            "browser measurements lack a same-session Chromium product, version or user agent")
    evidence_diag = browser_evidence.get("diagnosticUnqualified")
    evidence_target = browser_evidence.get("target") or {}
    evidence_browser = browser_evidence.get("browser") or {}
    evidence_run = browser_evidence.get("run") or {}
    require(browser_evidence.get("schemaVersion") == 1 and
            browser_evidence.get("kind") == "qualification-evidence" and
            browser_evidence.get("half") == "browser",
            "browser evidence is not a browser half v1")
    if diagnostic_unqualified:
        require(browser_evidence.get("qualification") == qualification and
                isinstance(evidence_diag, dict) and
                evidence_diag.get("label") == "diagnostic, unqualified build",
                "browser evidence lacks the diagnostic-unqualified label")
        require(evidence_diag.get("image") == image and evidence_diag.get("platform") == platform,
                "browser evidence diagnostic target differs from the media and matrix")
    else:
        # The existing normal browser producer omits qualification and the
        # diagnostic block; absence must never erase an old diagnostic label.
        require(browser_evidence.get("qualification") in (None, "not-assessed") and
                "diagnosticUnqualified" not in browser_evidence,
                "non-diagnostic browser evidence contains a diagnostic or qualified label")
    require(evidence_target.get("image") == image and evidence_target.get("platform") == platform,
            "browser evidence target differs from the media and matrix")
    require(evidence_browser.get("name") == "chromium" and
            evidence_browser.get("userAgent") == browser["userAgent"] and evidence_run.get("sample") == 1,
            "browser evidence browser, user agent or sample differs from the measured build")

    cpu_baseline = {"linux/amd64": "x86-64", "linux/amd64/v2": "x86-64-v2",
                    "linux/arm64": "armv8-a"}[platform]
    memory_bytes = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
    memory_gib = memory_bytes // GIB
    free_disk_gib = shutil.disk_usage(Path(iso).parent).free // GIB
    require(memory_gib > 0 and free_disk_gib > 0, "browser-host memory/disk profile is unavailable")
    env = {
        "VARIANT": variant,
        "FLAVOR": flavor,
        "STRICT_INSTALL_MODE": install_mode,
        "DIAGNOSTIC_UNQUALIFIED": str(diagnostic_unqualified).lower(),
        # Explicitly clear inherited diagnostic context for normal observations.
        "TUNAOS_INSTALLED_BOOT_DIAGNOSTIC": "1" if diagnostic_unqualified else "0",
        "TUNAOS_QUAL_SOURCE_DIGEST": source["source"],
        "TUNAOS_QUAL_SOURCE_CONFIG_DIGEST": measured_source_config,
        "TUNAOS_QUAL_SOURCE_REF": source["sourceRef"],
        "TUNAOS_QUAL_OVERLAY_DIGEST": source["overlay"],
        "TUNAOS_QUAL_INSTALLER_DIGEST": installer_digest,
        "TUNAOS_QUAL_ENGINE_DIGEST": source["engine"],
        "TUNAOS_QUAL_MEDIA_DIGEST": actual_iso,
        "TUNAOS_QUAL_PLATFORM": platform,
        "TUNAOS_QUAL_CPU_BASELINE": cpu_baseline,
        "TUNAOS_QUAL_HARDWARE_SCOPE": "qemu",
        "TUNAOS_QUAL_EXECUTION_KIND": "browser",
        "STRICT_PUBLISHED_MEDIA": "0",
        "TUNAOS_QUAL_BROWSER_NAME": browser_match.group(1),
        "TUNAOS_QUAL_BROWSER_VERSION": browser_match.group(2),
        "TUNAOS_QUAL_BROWSER_MEMORY_GIB": str(memory_gib),
        "TUNAOS_QUAL_BROWSER_FREE_DISK_GIB": str(free_disk_gib),
    }
    for key, value in env.items():
        require(isinstance(value, str) and "\n" not in value and "\r" not in value,
                f"unsafe environment value for {key}")
    binding = {
        "schema": "BrowserIsoSameByteGuestTest/v1",
        "qualification": qualification,
        "installMode": install_mode,
        "notice": (("Both-mode observation (plain and LUKS on these exact bytes); only "
                    "scripts/build-qualification-receipt.py may turn its results into a "
                    "qualification receipt. " if install_mode == "both" else
                    "Single-mode observation; full qualification is not assessed. ") +
                   "Consistency, not authentication: this test does not authenticate "
                   "the producer or qualify the target."),
        "producer": {**expected_producer, "artifactName": artifact_name, "artifactId": int(artifact_id)},
        "target": {"image": image, "slug": slug, "platform": platform, "cpuBaseline": cpu_baseline},
        "iso": {"sha256": actual_iso, "sizeBytes": size},
        "measurements": {"loadedWasm": loaded_wasm, "browser": browser,
                         "engineBuildResult": build},
        "identities": {"source": source["source"], "sourceRef": source["sourceRef"],
                       "overlay": source["overlay"],
                       "overlayBaseAnnotationMatched": overlay_result.get("baseAnnotationMatched"),
                       "installer": installer_digest, "engine": source["engine"]},
        "hostProfile": {"memoryGiB": memory_gib, "freeDiskGiB": free_disk_gib,
                        "measuredOnBrowserRunner": True},
        "missingBrowserIdentity": measurements.get("missingIdentity", []),
    }
    return env, binding


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iso", required=True)
    parser.add_argument("--measurements", required=True)
    parser.add_argument("--browser-evidence", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--payload-extractor", required=True)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--run-attempt", required=True)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--artifact-id", required=True)
    parser.add_argument("--artifact-name", required=True)
    parser.add_argument("--variant", required=True)
    parser.add_argument("--flavor", required=True)
    parser.add_argument("--slug", required=True)
    parser.add_argument("--platform", required=True)
    parser.add_argument("--install-mode", choices=("plain", "luks", "both"), default="plain")
    parser.add_argument("--diagnostic-unqualified", choices=("true", "false"), default="false")
    parser.add_argument("--out-env", required=True)
    parser.add_argument("--out-binding", required=True)
    parser.add_argument("--out-diagnostics", required=True)
    args = parser.parse_args(argv)
    diagnostics = {
        "schemaVersion": 1,
        "kind": "browser-selftest-receipt-extraction-diagnostics",
        "qualification": "diagnostic-unqualified",
        "status": "started",
        "payloads": [],
    }
    try:
        # Keep the extracted payloads on the job-scoped runner volume when
        # CI provides it; /tmp is a small tmpfs on some development hosts.
        with tempfile.TemporaryDirectory(
                prefix="browser-iso-receipts-",
                dir=os.environ.get("RUNNER_TEMP") or None) as payload_dir:
            source, installer = extract_media_receipts(
                args.iso, args.payload_extractor, payload_dir, diagnostics,
            )
        env, binding = validate_inputs(
            iso=args.iso, measurements=json_file(args.measurements, "browser measurements"),
            browser_evidence=json_file(args.browser_evidence, "browser evidence"),
            artifact_manifest=json_file(args.manifest, "artifact manifest"),
            source_receipt=source, installer_digest=installer, repository=args.repository,
            run_id=args.run_id, run_attempt=args.run_attempt, source_sha=args.source_sha,
            artifact_id=args.artifact_id, artifact_name=args.artifact_name,
            variant=args.variant, flavor=args.flavor, slug=args.slug, platform=args.platform,
            install_mode=args.install_mode, diagnostic_unqualified=args.diagnostic_unqualified == "true",
        )
    except (InputError, OSError, subprocess.CalledProcessError) as exc:
        print_installer_facts(diagnostics, diagnostics.get("sourceRef", ""))
        diagnostics["status"] = "failed"
        diagnostics["failure"] = bounded_diagnostic_text(str(exc))
        write_extraction_diagnostics(args.out_diagnostics, diagnostics)
        print(
            f"same-byte guest input validation failed: {exc}; "
            f"bounded receipt diagnostics: {args.out_diagnostics}", file=sys.stderr,
        )
        return 1
    print_installer_facts(diagnostics, diagnostics.get("sourceRef", ""))
    diagnostics["status"] = "validated"
    write_extraction_diagnostics(args.out_diagnostics, diagnostics)
    env_path = Path(args.out_env)
    env_path.parent.mkdir(parents=True, exist_ok=True)
    env_path.write_text("".join(f"{key}={value}\n" for key, value in env.items()), encoding="utf-8")
    Path(args.out_binding).write_text(json.dumps(binding, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"validated {binding['qualification']} {args.install_mode} same-byte guest inputs "
          f"for {args.slug} {binding['iso']['sha256']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
