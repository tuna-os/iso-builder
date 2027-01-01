# Qualification plan: editions without a direct encrypted install receipt

For [#858](https://github.com/tuna-os/iso-builder/issues/858). Dated 2026-12-31,
from `app/public/catalog-snapshot.json` as committed (`generatedAt`
2026-12-05). Check the snapshot again before you dispatch a cell: a newer import
can change a status.

This plan records no new receipt. The runs made so far, `wahoo-gnome` and
`yellowfin-niri`, failed and are described under [Batches](#batches). `guppy:gnome`
is left to [#833](https://github.com/tuna-os/iso-builder/issues/833).

## Measure one edition

Dispatch on `main`; a branch run writes no receipt. Take `<slug>` and `<runner>`
from the batch tables.

```sh
gh workflow run ci.yml --ref main \
  -f run_full=true -f only=<slug> -f retain_iso_artifact=true \
  -f strict_roundtrip_test=true -f strict_install_mode=both \
  -f diagnostic_unqualified=false -f runner=<runner>
```

Then record one outcome:

- **Green:** the run uploads `qualification-receipt-<slug>-run<id>-a<attempt>`.
  The edition stays unqualified until tunaOS commits the receipt and a new
  snapshot is imported ([QUALIFICATION.md](QUALIFICATION.md)).
- **Red:** file an issue with the run, the failed step and the errors from its
  diagnostics. Do not raise a budget to make it pass.

Run one cell of a batch first. If it fails for a cause that the whole batch
shares, fix that cause before you dispatch the rest.

## Batches

The order is by runner and desktop. Batch 1 needs no GPU host. The others need
`karnataka-gpu`, because hosted runners cannot show those desktops.

| Batch | Desktop | `<runner>` | `<slug>` |
|---|---|---|---|
| 1 | GNOME | `github` | `grouper-gnome-zfs`, `marlin-gnome-cachyos`, `bonito-rawhide-hwe`, `hummingbird-gnome`, `wahoo-gnome` |
| 2 | KDE | `karnataka-gpu` | `flounder-sid-kde`, `sailfin-kde`, `guppy-kde`, `wahoo-kde`, `skipjack-kde-hwe`, `albacore-kde-hwe`, `marlin-kde-cachyos` |
| 3 | niri | `karnataka-gpu` | `yellowfin-niri`, `albacore-niri`, `skipjack-niri`, `sailfin-niri`, `bonito-rawhide-niri` |
| 4 | COSMIC | `karnataka-gpu` | `sailfin-cosmic`, `wahoo-cosmic`, `hummingbird-cosmic` |
| 5 | XFCE, Pantheon | `karnataka-gpu` | `sailfin-xfce`, `guppy-xfce`, `marlin-pantheon` |

Batch 1, `wahoo-gnome`:
[run 53057081249](https://github.com/tuna-os/iso-builder/actions/runs/53057081249)
(main at 5ea0785) failed at the step "verify exact retained ISO under current
strict harness". The plain and the LUKS leg both ran, both reached the installer's
summary page, and both stopped there. Neither submitted an install, so no install
or reboot was measured. Each leg's serial log and `walkthrough-gnome.json` report
the same error:

```text
not ok - strict GNOME GUI transaction: summary card does not exactly match the intended target or encryption: Filesystem: expected 'btrfs', observed 'XFS'
```

The plain leg's summary frame also shows `XFS`.

- **Cause:** the live media sets `xfs`. Its `/etc/bootc-installer/recipe.json`
  and `images.json` both say `"filesystem": "xfs"` for this image, while the
  `images.json` inside the installer flatpak has no `xfs` entry. The harness
  expects btrfs because XFS is only for EL10
  ([#727](https://github.com/tuna-os/iso-builder/issues/727)), and `wahoo` is
  Fedora ELN (`package_target = "eln"`). So the fault is in the live recipe from
  tuna-os/tunaOS, and the harness check stays as it is. If ELN should count as
  EL and keep XFS, that ruling has to change first.
- **Second stop:** the installer bundle is not measured for GNOME
  (`sha256:020299cea403ed4f3f7d0bbff54291101f253ea02eedaa1914c86ddafe5b4815`),
  so the run cannot pass yet. No digest is pinned, because the walkthrough did
  not finish. See [harness/README.md](../harness/README.md).
- **Also seen, not the stop:** the live boot printed `not ok - /usr is read-only`,
  and the branding report failed `boot.bls` (`branding_policy=report`).
- **Installer log:** this failure does not need it. Note that the capture added
  after yellowfin-niri reads only `~/.var/app/org.tunaos.Installer*`, not the
  GNOME installer's `org.bootcinstaller.Installer`. A GNOME install that fails
  after it is submitted would not keep its log through that capture.

The other four batch 1 cells are not EL10 either, so they are likely to stop the
same way if their live recipes also say `xfs`. This run does not show their
recipes. `guppy:gnome` showed the same mismatch in run 51567653339. Fix the
recipe before you dispatch the rest of batch 1.

Batch 3, `yellowfin-niri`:
[run 53065397134](https://github.com/tuna-os/iso-builder/actions/runs/53065397134)
failed at the installer's welcome page, on both the plain and the LUKS leg. The
live page now offers "Install now" where the harness looked for "Get started".
The change that adds this note fixes the harness, but no receipt exists yet:
run `yellowfin-niri` again. That run may then stop only on the unmeasured
installer digest. Pin it as [harness/README.md](../harness/README.md) describes.

[Run 53077890771](https://github.com/tuna-os/iso-builder/actions/runs/53077890771)
(main at f34c10d) is red at `strict-guest`. It got past the welcome page, and
the installer accepted both installs. Both legs then showed "Step 9 of 9 · Done,
Installation failed, Check the installation log for details":

- plain: last progress "Step 7 of 8 — Configuring your system";
- LUKS: last progress "Step 8 of 9 — Configuring your system".

The harness reports `not ok - strict Niri GUI transaction: installer reported
failure`. **The run does not show the cause.** The log panel in the frames stays
near partitioning, and the serial logs hold no installer error. The installer's
own log
(`~/.var/app/org.tunaos.InstallerNiri/.local/state/tuna-installer/install.log`)
was lost with the live guest. So the owner of the fault (fisherman,
bootc-installer, the image or the harness) is not known, and no digest is pinned:
the unmeasured digest is not the only stop.

The harness now reads the end of that log over the serial console when a strict
walkthrough fails, into `installer-log-<mode>.txt` in the diagnostics. Run
`yellowfin-niri` again and read that file before you dispatch the rest of batch
3. The other four niri cells use the same installer and are likely to fail the
same way. Other batches may share it too if the fault is in fisherman's
configuration step, which the logs cannot yet tell.

`flounder-sid-kde` is first in batch 2 because `flounder-sid:kde-nvidia` can
inherit its receipt.

## nvidia editions

### Proposed exception: inherited receipts

Accept the sibling's receipt for these 10 editions, with no run of their own.
The maintainer already decided to assume nvidia when its desktop qualifies
([QUALIFICATION.md](QUALIFICATION.md)), because the strict guest has no GPU.

| nvidia edition | Receipt comes from |
|---|---|
| `yellowfin:gnome-nvidia` | `yellowfin:gnome` |
| `albacore:gnome-nvidia` | `albacore:gnome` |
| `skipjack:gnome-nvidia` | `skipjack:gnome` |
| `marlin:gnome-nvidia` | `marlin:gnome` |
| `yellowfin:kde-nvidia` | `yellowfin:kde` |
| `albacore:kde-nvidia` | `albacore:kde` |
| `skipjack:kde-nvidia` | `skipjack:kde` |
| `bonito:kde-nvidia` | `bonito:kde` |
| `marlin:kde-nvidia` | `marlin:kde` |
| `flounder:kde-nvidia` | `flounder:kde` |

The exception does not prove that the nvidia image itself installs, unlocks its
encrypted disk or reboots. It does not cover the driver on real hardware. It
ends for an edition when its sibling is no longer `qualified`.

### Not covered by the exception yet

- `flounder-sid:kde-nvidia`: its sibling `flounder-sid:kde` has no receipt.
  Measure the sibling (batch 2), then import the new snapshot.
- `bonito:gnome-nvidia`: `inherited-live-overlay-stale`. `bonito:gnome` is
  qualified, but this entry has no live overlay digest. It needs a tunaOS
  overlay rebuild or a newer snapshot; a strict run of the sibling does not
  supply one.
