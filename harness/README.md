# Strict qualification harness

This directory is the harness that `ci.yml` and `strict-reuse.yml` run against
an ISO: `scripts/iso-e2e.sh`, the installer and first-boot drivers in
`scripts/lib/`, and the files they read at run time.

## Where it came from

It was copied without changes from tunaOS commit
`371bd482959a3a192f190b23e1a25aef2c717648` (tunaOS#5078). Until this move,
`ci.yml` checked out that commit as `tunaos-e2e` and `tunaos-e2e-current`.
That commit is on no tunaOS branch, and tunaOS `main` does not have these
files. This repository is their only consumer, so they now live here and run at
the same commit as the workflow that calls them.

The copy keeps tunaOS's layout, so every path that `iso-e2e.sh` builds from
`$SCRIPT_DIR` still resolves:

- `scripts/` holds the files that `iso-e2e.sh`, `extract-iso-payloads.py` and
  `lib/gnome_installer_driver.py` run, import or read.
- `tests/installer-screens.yaml` and `tests/install-pipeline-screens.yaml` are
  read at run time by `installer-walkthrough.py` and `install-checkpoints.py`.
- `tunaos.toml` is tunaOS's config at that commit. `lib/branding_ocr.py` reads
  it for each variant's product name and accent (report-mode branding OCR), and
  `tests/conftest.py` loads it. The loader at that commit refuses newer tunaOS
  configs (unknown keys `disk_images`, `flatpak_remotes`, `installer_medium`),
  so the copy stays at that commit.

## What changed in the move

The harness files did not change. The callers changed:

- `justfile`, `scripts/replay-strict-frames.py` and both workflows use
  `harness/` instead of a tunaOS checkout.
- A qualification receipt names the harness as `tuna-os/iso-builder` at the
  producer commit (`GITHUB_SHA`). Receipts made before the move name
  `tuna-os/tunaOS` at the pinned commit.

One change came later: `tunaos.toml` no longer carries
`iso_delivery.retained_r2_isos` (an empty R2 inventory; iso-builder uses no
R2). `lib/tunaos_config.py` treats that key as optional, and still validates
it when a tunaOS config carries it.

## Measuring a new installer bundle

A GNOME run passes only when the installer digest is listed for `gnome` in
`scripts/lib/measured-bundles.json`. For a new bundle, run strict on both legs:
the driver walks every page, then fails the run on the unmeasured digest. Run
`scripts/measure-installer-bundle.py --de gnome --run <id> --slug <slug> --write`
on that evidence, commit the pin, and run strict again to qualify the cell.
Pantheon uses the same driver but has its own `pantheon` list.

## Tests

`tests/` holds the tunaOS tests that cover these files. The required
`qualification-contract` check runs them. To run them from the repository root:

```bash
just test-harness
```

`DESELECTED.txt` lists the tests that check tunaOS repository files (its
workflows, `build_scripts/`, `just/` recipes and `scripts/gen-matrix-status.py`),
not harness behaviour. They pass in tunaOS at the source commit and cannot pass
here. Tests that only exercise tunaOS's own workflows and live-ISO producer were
not copied.
