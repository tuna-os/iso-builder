# Qualification plan: editions without a direct encrypted install receipt

For [#858](https://github.com/tuna-os/iso-builder/issues/858). Dated 2026-12-31,
from `app/public/catalog-snapshot.json` as committed (`generatedAt`
2026-12-05). Check the snapshot again before you dispatch a cell: a newer import
can change a status.

This is a plan. No cell below was run for it, so it records no new receipt and
no new blocking fault. `guppy:gnome` is left to
[#833](https://github.com/tuna-os/iso-builder/issues/833).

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

Batch 3, `yellowfin-niri`:
[run 53065397134](https://github.com/tuna-os/iso-builder/actions/runs/53065397134)
failed at the installer's welcome page, on both the plain and the LUKS leg. The
live page now offers "Install now" where the harness looked for "Get started".
The change that adds this note fixes the harness, but no receipt exists yet:
run `yellowfin-niri` again. That run may then stop only on the unmeasured
installer digest. Pin it as [harness/README.md](../harness/README.md) describes.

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
