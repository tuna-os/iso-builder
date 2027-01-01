# Qualification plan: editions without a direct encrypted install receipt

For [#858](https://github.com/tuna-os/iso-builder/issues/858). Dated 2026-12-31,
from `app/public/catalog-snapshot.json` as committed (`generatedAt`
2026-12-05). Check the snapshot again before you dispatch a cell: a newer import
can change a status.

This plan records no new receipt. The runs made so far, of `wahoo-gnome` and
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

- **Cause:** the harness expectation was stale. The live media's
  `/etc/bootc-installer/recipe.json` and `images.json` set `"filesystem": "xfs"`
  for this image, and that is correct. Fedora ELN ships no `btrfs.ko`, so
  `wahoo` cannot mount a btrfs root
  ([tunaOS#6331](https://github.com/tuna-os/tunaOS/issues/6331),
  [tunaOS#6474](https://github.com/tuna-os/tunaOS/pull/6474); `wahoo:gnome` run
  52650008374 failed with `unknown filesystem type 'btrfs'`). The harness
  expected btrfs for every variant outside EL10. The change that adds this note
  makes it expect XFS for `wahoo`; run `wahoo-gnome` again.
- **Second stop:** the installer bundle is not measured for GNOME
  (`sha256:020299cea403ed4f3f7d0bbff54291101f253ea02eedaa1914c86ddafe5b4815`),
  so the run cannot pass yet. No digest is pinned, because the walkthrough did
  not finish. See [harness/README.md](../harness/README.md).
- **Also seen, not the stop:** the live boot printed `not ok - /usr is read-only`,
  and the branding report failed `boot.bls` (`branding_policy=report`).
- **Installer log:** this failure does not need it.

[Run 53098606219](https://github.com/tuna-os/iso-builder/actions/runs/53098606219)
(`wahoo-gnome`, main at 0eafada, so with #866 and without #867) is red at
`strict-guest`. The XFS fix got it past the card check: on the plain summary,
target, filesystem, encryption, image and erase warning all read as expected.
Both legs then stopped with:

```text
not ok - strict GNOME GUI transaction: summary crop contains uncertain OCR words
```

Neither leg pressed Install, so no install or reboot was measured.

- **Cause (plain):** this installer adds a "What the install changes" section to
  the summary, and the Install button is not on screen. Its 90x35 crop at
  (595,645) holds blank card and the card's edge, which tesseract reads as `re`
  at confidence 8.8 (reproduced from the frame with tesseract 5.5.5; the floor
  is 40). No crop or image preprocessing can find a button that is not there.
- **LUKS:** the same error string at the summary. Its frame is private (it
  follows password entry), so the failing crop is not shown. The same layout is
  the likely cause.
- **Harness change:** when the Install control cannot be read and the page has
  that section, the driver now wheels the summary to its end, captures
  `summary-scrolled` and stops. It does not press anything, and the confidence
  floor is unchanged. Where the button sits after scrolling is **not measured**,
  so `wahoo-gnome` still cannot pass. No guest has run the scroll yet.
- **Installer digest:** still
  `sha256:020299cea403ed4f3f7d0bbff54291101f253ea02eedaa1914c86ddafe5b4815`,
  still unmeasured. None is pinned: the walkthrough did not finish.
- **Installer log:** both captures read `(timed out)`, and the serial logs show
  `syntax error near unexpected token` for the cut-off probe, which #867
  addresses. The guest journal shows the GNOME installer logging to
  `~/.var/app/org.bootcinstaller.Installer/cache/bootc-installer/installer-debug.log`,
  and the capture now reads that file too. Whether it holds the full output of an
  install is not confirmed.

[Run 53111087198](https://github.com/tuna-os/iso-builder/actions/runs/53111087198)
(`wahoo-gnome`, main at 828b65c) is red at `strict-guest`. Both legs reached the
summary, did not find Install at its old place, wheeled the page, captured
`summary-scrolled` and stopped. Neither pressed Install, so no install or reboot
was measured.

- **Plain:** the card checks passed (target, XFS, no encryption, image, erase
  warning). The scrolled frame shows the end of the page with Install centred at
  (639,520). Tesseract 5.5.5 reads the label there, in the driver's 90x35 crop,
  at confidence 84.6.
- **LUKS:** the same stop. Its frames are private, so the button's place in that
  leg is not measured.
- **Installer log:** both captures worked. Each reads the GNOME installer's
  `installer-debug.log` up to the confirm page: disk `/dev/vda`, filesystem
  xfs, encryption `none` (plain) and `luks-passphrase` (LUKS), "plan binding
  yes". They hold no install output, because nothing was submitted. The other
  path they try, `org.tunaos.Installer*`, does not exist on this media.
- **Harness change:** after the scroll, the driver now checks the fresh frame
  (the "What the install changes" and "Selected image" headings and the
  `/dev/vda` erase line at their places), then presses Install only if the exact
  label and the enabled button are read at (639,520). Anything else is refused.
  No guest has run this yet.
- **Installer digest:** the same, still unmeasured. None is pinned: no
  walkthrough has finished.
- **Next** (done in run 53121826084): run `wahoo-gnome` again.

[Run 53121826084](https://github.com/tuna-os/iso-builder/actions/runs/53121826084)
(`wahoo-gnome`, main at 5a54d8b) is red at `strict-guest`. Both legs scrolled the
summary, pressed Install at (639,520) and then stopped with:

```text
not ok - strict GNOME GUI transaction: GUI did not transition from summary to progress
```

- **Plain:** the installer started the install (no encryption). The public frames
  go from `Installing Wahoo...` at 0:00, 0% to 2:08, 24%.
- **LUKS:** the installer started the install (`luks-passphrase`). The public
  frames after submit go from 0:01, 0% to 2:10, 25%, and include
  `Almost ready...`.
- **Cause:** harness. The installer now shows a Cancel button under the progress
  panel, which lifts the panel about 39px: title at y 487 (was 525-535), clock at
  583, warning at 619, bar at 563-570. The driver classed each such frame as
  `unknown`. The change that adds this note accepts that second place. It still
  requires the title, warning, clock, percentage and bar from the same frame.
- **Still unmeasured:** neither install finished while it was watched, so no done
  page, reboot or installed system was seen. Whether the install ends within the
  driver's observation bound is not known. The LUKS leg's scrolled button is now
  measured by its accepted press.
- **Installer digest:** the same
  `sha256:020299cea403ed4f3f7d0bbff54291101f253ea02eedaa1914c86ddafe5b4815`.
  None is pinned: no walkthrough has finished.
- **Next:** an operator dispatches `wahoo-gnome` on `main` again. The other
  batch 1 cells and the other cells that use the GNOME driver depend on this fix
  where they ship this installer bundle.

The other four batch 1 cells do not share this cause in the same way. The GNOME
driver expects btrfs for all four. Check the recipe each one boots with against
the tunaOS policy for that cell before you dispatch it. On tunaOS main at
aca2b23 (2027-01-01), `[installer] btrfs_cells` in `tunaos.toml` and
`installer-recipe-backend.sh` give:

| `<slug>` | tunaOS default | Against the GNOME driver |
|---|---|---|
| `hummingbird-gnome` | btrfs (listed in `btrfs_cells`) | matches |
| `grouper-gnome-zfs` | ext4 (composefs, kernel without the btrfs fs-verity fix) | expected to be refused |
| `marlin-gnome-cachyos` | ext4 (same reason) | expected to be refused |
| `bonito-rawhide-hwe` | xfs (not yet in `btrfs_cells`) | expected to be refused |

These are forecasts from tunaOS's files, not measurements: this run shows none of
these recipes. An ext4 or xfs recipe here follows tunaOS policy and is not by
itself a recipe fault. The harness has no rule for ext4, and this change does not
add one. `guppy:gnome` (composefs, not in this batch) showed `XFS` in run
51567653339, which is left to #833.

Of the later batches, `wahoo-kde` and `wahoo-cosmic` also keep XFS. The KDE and
COSMIC drivers do not check the filesystem value, so they need no change for it.
`marlin-pantheon` (batch 5) uses the GNOME driver, which expects btrfs. tunaOS
probes it as ext4 (composefs), so check its recipe before you dispatch it.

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

[Run 53090691906](https://github.com/tuna-os/iso-builder/actions/runs/53090691906)
(main at 92e4728) is red at `strict-guest` again. The installer accepted both
installs, and both ended on "Installation failed, Check the installation log for
details":

- plain: last progress seen "Step 6 of 8 — Installing your apps...";
- LUKS: last progress seen "Step 7 of 9 — Installing your apps...".

**The run does not show the cause.** `installer-log-plain.txt` and
`installer-log-luks.txt` each hold only:

```
===== installer-log =====
(timed out)
```

The capture was broken. In both serial logs, the probe command arrives without
its first 62 characters, and bash rejects the rest:

```
-bash: syntax error near unexpected token `do'
```

So `install.log` was never read. The login banner asks the terminal for its
background colour just before this, and that reader may have taken the input;
the run does not prove it. The log panel in the frames stays at partitioning,
and a search of the serial logs found no installer error. The owner of the fault
(fisherman, the niri installer, the image or the harness) is not known, and no
digest is pinned.

`harness/scripts/live-serial-diag.py` was then changed (#867) to send a short
command until the shell answers, and only then send a probe. The next run shows
that the capture works.

[Run 53104151344](https://github.com/tuna-os/iso-builder/actions/runs/53104151344)
(main at 89095ee, `strict_install_mode=both`) is red. The installer accepted both
installs, and both ended on "Step 9 of 9 - Done" with `installer reported
failure`. Both installer logs are complete up to the exit (long lines are cut at
400 characters).

| Leg | Failed step | Last progress step |
|---|---|---|
| plain | creating the user (`user_failed`) | 7 of 8, "Configuring installed system" |
| LUKS | creating the user (`user_failed`) | 8 of 9, "Configuring installed system" |

`installer-log-plain.txt` and `installer-log-luks.txt` hold the same error. In
these lines, `<deploy>` replaces the long deployment path, and `[...]` marks a cut.
No line holds a password or a key.

```text
+ chroot <deploy> useradd --create-home --shell /bin/bash --groups wheel tunaose2e
useradd: /etc/skel/.bash_logout: Bad file descriptor
useradd: /usr/etc/skel/.bash_profile: Bad file descriptor
Creating mailbox file: No such file or directory
+ mv <deploy>/var/home/tunaose2e /mnt/fisherman-target/ostree/deploy/default/var/home/tunaose2e
+ chroot <deploy> chpasswd
chpasswd: cannot open /etc/passwd
[...]
fisherman: fatal: creating user: chpasswd (<deploy>): chroot <deploy> chpasswd: exit status 1
=== install exited: exit status 1 ===
```

- **Shown:** partitioning, encryption (LUKS leg), the OS deploy, the bootloader
  and the Flatpak copy all finished. `useradd` printed the errors above and the
  install went on. `chpasswd` then exited 1, and fisherman stopped. No reboot of
  an installed system was measured.
- **Owner (inferred):** the failing step is in fisherman, the install backend,
  which creates the user in a chroot of the new ostree deployment. The logs do
  not show why `/etc/passwd` cannot be opened there. It can be how fisherman
  prepares that chroot, or the `yellowfin:niri` image. The harness only drives
  the installer's screens, and nothing shows a fault in it or in the niri
  front end.
- **Installer digest:**
  `sha256:04da7799b96bc61a534137e988bfaea985359a08391c7c7242197ef7bab666a7`,
  unmeasured. None is pinned: both installs failed.

**Next:** fix the user creation in fisherman (or in the image, if that is where
the cause is), then run `yellowfin-niri` again with a live image that has the
fix. Do not dispatch the rest of batch 3 until then. The other four niri cells
use the same installer and are likely to fail the same way. Whether the earlier
niri runs or other batches share this fault is not known.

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
