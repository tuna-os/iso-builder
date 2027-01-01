# AGENTS.md — agent guide for tuna-os/iso-builder

Build a bootable **live ISO from any bootc image, entirely in the browser** —
no server, no upload. The same engine CI uses
([tacklebox](https://github.com/tuna-os/tacklebox)) compiled to WebAssembly and
run client-side, served from <https://iso.tunaos.org>. `native/` is the
desktop app around the same engine; `worker/` is the CORS relay.

Human docs: [`README.md`](README.md) (architecture, the relay sequence
diagram), [`native/README.md`](native/README.md),
[`native/package/README.md`](native/package/README.md) (signing).

## The engine is not in this repo

ISO-building behaviour lives in **tacklebox**. This repo pins it as a Go module
in `native/go.mod` (Renovate bumps the digest), and CI rebuilds
`app/public/tbox.wasm` from tacklebox at that pinned commit.

So `app/public/tbox.wasm` and `app/public/wasm_exec.js` are **build output,
not source**, and `.gitignore` excludes them (`app/**/*.wasm`). The `wasm` job
builds the engine. The `e2e` job puts that artifact in `app/public/` and tests
it. Two consequences:

- Do not commit a rebuilt `tbox.wasm` (or `git add -f` one). Git cannot
  delta-compress a `.wasm` file, so each revision adds 12 MB of permanent
  history. This repo history already holds six revisions (#152).
- To change what the builder does, change tacklebox and bump the pin here.

`wasm_exec.js` is taken from `$(go env GOROOT)/lib/wasm/` rather than git,
because that shim must match the compiler that produced the binary — a second
blob that can skew independently.

Resolving the pin has a wrinkle worth knowing: a Go pseudo-version carries a
12-char abbreviated commit, and `actions/checkout` cannot resolve one (it
fetches the ref verbatim and git exits 1), so the workflow expands it to a full
SHA through the API first.

## Three OS-native jobs, because Go hides files from you

`exec_windows.go`, `exec_darwin.go`, `blockdev_*.go`, `managed_*.go` and
`vm_darwin.go` carry filename build constraints. `go vet`/`test`/`build` on
Linux **silently never touches any of them** — confirmed with
`go list -f '{{.GoFiles}}'`. Under a single Linux job, a broken commit to any
Windows- or macOS-only file merged with fully green CI. Hence `native-linux`,
`native-windows` and `native-macos` on real runners.

`native-windows`, `native-macos` and `e2e` are **skipped on
`workflow_dispatch`** on purpose: a nine-cell full-matrix sweep used to drag
~36 jobs that prove nothing about the engine while competing for the runner
pool the cells need. Required checks are evaluated from `pull_request` runs
regardless, so that skip cannot weaken a merge gate.

## Required checks on `main`

The repository ruleset "tier-b: required checks" requires three checks on
`main`: `qualification-contract` (`python -m pytest -q tests`, the same as
`just test`), `native-linux` and `wasm`. An organization ruleset also blocks
deletion and force pushes.

`native-windows`, `native-macos` and `e2e` are not required checks. A red
result from one of them does not block a merge, so read their results before
you merge. Each job also runs only when its paths change (the `changes` job),
and GitHub counts a skipped required check as passed. A pull request that
changes only Markdown, `docs/`, `examples/` or `desktop/` runs none of them.

## What the e2e tiers prove

The e2e suite is two tiers:

- **`e2e`** — runs on each pull request and push that changes code,
  `--grep-invert @full`. Page load and inspect only, ~2 min, no ISO written.
  It is the only browser check on a pull request, but it is not required.
- **`full-matrix`** — dispatch-only, one cell per edition, each building
  and validating a multi-GB ISO.

`@full` is a **format** proof: size >100 MB and the ISO9660 `CD001` magic at
sector 16. The guest step chained behind it (`harness/scripts/iso-e2e.sh`)
proves more, but not the same thing for each cell:

- **The 77 TunaOS cells (`qualify: true`)**: a green cell proves a browser
  build and a live boot under QEMU. An installer walkthrough also runs, but it
  is advisory. A green cell does not prove an encrypted install or a reboot.
  Only `strict_roundtrip_test` with `strict_install_mode=both` proves those.
- **The two reference cells (`bluefin-dakota`, `aurora-stable`)**: a green cell
  also proves a LUKS install and a reboot of the installed system. These cells
  are outside the catalog, so they spend their download and unpack in the
  inspect phase, not after the build click.

The `full-matrix-report` job joins all cells of a sweep into one dated table in
its step summary, its log and the `full-matrix-report-*` artifact. It also runs
after a cancelled sweep. A planned cell that left no result shows `no result`.

The browser app refuses to build an edition that
`app/public/catalog-snapshot.json` does not qualify. That cell is red, but the
report shows its browser build as `gated`, not `fail`, unless the run was
dispatched with `diagnostic_unqualified`. Two lists above the table separate the
gated editions from those that failed although qualified. The second list also
takes every other red cell, for example an unqualified edition that fails in a
diagnostic run; its entry names the catalog status. Start with the second list.

**Diagnose each red cell as a new finding, and do not "fix" it by raising
budgets.** The two engine bugs that once made this job mostly red (a layer
fetch hang and the wasm32 4 GiB ceiling) are fixed
([tacklebox#156](https://github.com/tuna-os/tacklebox/issues/156)). The
sweep of 2026-12-31 to 2027-01-01 had 50 green cells, 26 gated cells and 3 new
findings. The causes of all three were established later, and `bonito:niri` (on
the GPU runner) and `ublue-os/aurora:stable` have since passed on `main`
([docs/full-matrix-results.md](docs/full-matrix-results.md)).

## Concurrency is tuned, not boilerplate

Dispatch runs get their own group keyed on `run_id` so a sweep neither cancels
nor is cancelled — a shared branch key once wiped six cells mid-pull as "The
operation was canceled", and the sweep taught us nothing about those bases.
Everything else groups on `head_ref || ref`, after tacklebox piled up 26+ stale
Renovate-rebase runs and starved the shared macOS/Windows pool
([tacklebox#139](https://github.com/tuna-os/tacklebox/issues/139)).

## This repository does not deploy

Production deploys of **both** `iso.tunaos.org` and `relay.tunaos.org` come
only from [`iso-builder-ci.yml`](https://github.com/tuna-os/escape-hatch/blob/main/.github/workflows/iso-builder-ci.yml)
in tuna-os/escape-hatch, which holds the builder under `iso-builder/`. A merge
here does not change production. Do not add a deploy job, do not deploy by hand
from `app/` or `worker/`, and do not re-run the `deploy` job of an old run: each
one replaces the current site or relay with an older one.
`tests/test_deploy_wrangler_lock.py` fails if a workflow can deploy. To deploy
or roll back, use the
[Escape Hatch runbook](https://github.com/tuna-os/escape-hatch/blob/main/iso-builder/runbooks/deploy-and-rollback.md).

## Checks

```bash
cd native && go vet ./... && go test -race ./...   # needs the GUI toolkit headers
just test                                          # the required qualification-contract check
cd e2e && npx playwright test --grep-invert @full  # the e2e inspect tier
```

`native-linux` installs `libgl1-mesa-dev xorg-dev libxxf86vm-dev
libwayland-dev libxkbcommon-dev` before vetting; without them the Go build
fails on missing X11 headers rather than on anything in the code. Packaging
recipes live in `native/justfile` — note the Windows cross-build warning
there about leftover `CGO_CFLAGS`/`CGO_LDFLAGS` from a native Linux Fyne
build producing "cannot find -lX11" errors that have nothing to do with
Windows.

## Working alongside Hive

This repository is worked by Hive, an automated agent fleet that claims
issues labelled `stage/010-actionable` + `approved-direction`. If you are
an agent that is not Hive, feed and unblock that pipeline rather than
running a parallel one. Canonical guidance:
<https://github.com/tuna-os/.github/blob/main/AGENTS.md#working-alongside-hive>

- Don't implement or open a PR covering a `stage/010-actionable` +
  `approved-direction` issue unless James explicitly directs you to;
  skip anything with a live `hive:claim`, `stage/020-claimed`, or
  `stage/030-pr-in-progress`.
- Shape Hive-ready issues (problem, evidence, scope, acceptance
  checklist) instead of writing parallel PRs, and never add
  `approved-direction` to your own filings — that is a human signal.
- An open PR covering an issue locks Hive out of it
  (`stage/040-covered-by-pr`), even if red or abandoned: land promptly
  or close it and release the issue. Resolve review threads promptly.
- Be CI-light: never re-run a full suite to check greenness (cancelled
  ≠ failed), don't push no-op branch updates, batch related changes.
- Label honestly (`epic` is never-claim; `stage/045-needs-decision`
  parks for a maintainer ruling) and don't strip Hive's `stage/*`,
  `agent/*`, or `hive/*` labels.
- Security-sensitive work (auth, crypto, canonicalisation,
  account-recovery, sec-check findings) stays human-gated: shape the
  issue, flag the risk, and stop.
