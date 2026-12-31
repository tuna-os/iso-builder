# iso-builder Roadmap

**Last updated**: 2026-09-18 | **Maintainer**: tuna-os (hanthor) / tacklebox team

---

## Mission

Build a bootable **live ISO from any bootable container image — entirely in the
browser**. No server, no upload: the same engine CI uses (tacklebox) is compiled
to WebAssembly and runs client-side at <https://iso.tunaos.org>. The intended
experience: pick a base + desktop, inspect layers instantly, click build, and
stream a custom bootable ISO to local storage.

---

## Current Status (September 2026)

- Live at iso.tunaos.org; tacklebox compiled to `GOOS=js GOARCH=wasm` (`tbox.wasm`).
- Playwright E2E suite drives the real WASM engine against live registries.
- Native cross-platform desktop writer app (`native/`) implements multi-boot drive management across Linux, macOS, and Windows.
- Browser streaming and OPFS quota management implemented (#47, #48, #49).
- Browser build readiness verification ongoing (#126, full-matrix pipeline).
- The [2026-12-22 full-matrix sweep](docs/full-matrix-results.md) (run 51069906969) finished all 79 editions: 48 built and booted live, 26 were gated by the catalog, and 5 failed for reasons not known at the time. Encrypted install and reboot is not yet measured for the TunaOS cells (#126). A [2026-12-23 re-run of the 5 failures](docs/full-matrix-results.md#re-run-of-the-5-findings) (run 51269643000) turned 2 of them green (browser build and live boot only) and left 3 red. A [further 2026-12-23 run](docs/full-matrix-results.md#follow-up-run-of-2-findings) (run 51331332397) turned `marlin:niri` green for browser build and live boot, which left `projectbluefin/dakota:stable` and `ublue-os/aurora:stable` red. `aurora-stable` then passed, with a LUKS install and reboot ([run 51581900579](docs/full-matrix-results.md#aurora-run-51581900579), 2026-12-24). `bluefin-dakota` is a [documented exception](docs/full-matrix-results.md#documented-exception-bluefin-dakota) ([#822](https://github.com/tuna-os/iso-builder/issues/822)), not a pass. A fresh full sweep is due after the tacklebox bump ([#846](https://github.com/tuna-os/iso-builder/pull/846)), and encrypted install and reboot is still not established for current `main`.

### Priorities

| Priority | Item | Tracking | Status |
|----------|------|----------|--------|
| P0 | Fix browser download stall near 64 MiB (blocks all large builds) | #49 | 🟢 Complete |
| P0 | Stream downloads to disk instead of buffering in JS heap | #47 | 🟢 Complete |
| P1 | OPFS quota strategy for large editions (8 GB+ ceiling) | #48 | 🟢 Complete |
| P1 | Native cross-platform writer app (Fyne wrapping tacklebox) — write recipes directly to USB | #1 | 🟢 Complete |
| P2 | Default UX: persistent extendable multi-boot drive, not one-shot burn | #3, #2, #4 | 🟢 Complete |
| P0 | Verify every catalog edition builds, installs with encryption, and reboots on current `main` | #126, full-matrix workflow | 🟡 Verification active |

---

## Quarterly Goals

### Current Quarter (2026 Q4) — "Mature"

**Theme**: Establish validated browser channel compatibility and release signed/notarized native desktop writer distribution packages.

| Goal | Owner | Tracking | Status |
|------|-------|----------|--------|
| Browser channel compatibility validation across all catalog editions | iso-builder | #126 | 🟡 Active |
| Versioned TunaOS Media Writer (Escape Hatch) downloads for Linux, macOS, and Windows | media-writer | [`media-writer-v*` releases](https://github.com/tuna-os/media-writer/releases) | 🟢 Shipped |
| Desktop package signing and macOS notarization | media-writer | [Release signing status](https://github.com/tuna-os/media-writer/releases/download/media-writer-v0.11.0/signing.json) | 🟡 Pending — macOS ad hoc; Windows MSI and Linux Flatpaks unsigned |
| Multi-boot USB drive bundle format contract and restore/recovery verification | iso-builder | docs/ | ⚪ Planned |

The Media Writer releases are the versioned desktop distribution channel.
The Fyne app in `native/` is not a separate release channel.

### Next Quarter (2027 Q1) — "Scale"

| Outcome | Evidence required | Status |
|---------|-------------------|--------|
| Multi-arch ISO build target support (`arm64` + `x86_64`) | CI matrix build artifacts published to release catalog | ⚪ Planned |
| Automated mirror & IPFS fallback distribution for ISO artifacts | Integrity checksums & automated sync verification | ⚪ Planned |

---

## Technical Debt Backlog

| Item | Issue | Priority | Effort |
|------|-------|----------|--------|
| Complete desktop package signing and macOS notarization | [media-writer](https://github.com/tuna-os/media-writer) | P1 | M |
| Renovate dependency health tracking | #7 | P2 | L |

---

## How to Contribute

See the README for the [static browser-app development workflow](README.md#develop)
and `tbox.wasm` rebuild instructions. Native writer contributors should also read
the [platform-specific build and test guide](native/README.md). Pick an issue from
the priorities above or comment on a goal you would like to own.

---

## Roadmap Governance

This roadmap is maintained by the strategist agent. Updates are published after
major milestones or quarterly. Propose changes via PR to this file with an issue
reference.

---
*Generated by strategist agent at ACMM L6. Updated 2026-09-18.*
