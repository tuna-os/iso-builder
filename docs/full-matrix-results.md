# Full-matrix results

The latest full sweep of the browser builder, for
[#126](https://github.com/tuna-os/iso-builder/issues/126).

- Date (UTC): 2026-12-31 to 2027-01-01
- Run: [53055952533](https://github.com/tuna-os/iso-builder/actions/runs/53055952533) (`workflow_dispatch` of `ci.yml` on `main`, `run_full=true`, all editions)
- Commit: [`80a1e67218b14638d5aa0f43cd066a016e8d1b33`](https://github.com/tuna-os/iso-builder/commit/80a1e67218b14638d5aa0f43cd066a016e8d1b33), which includes the tacklebox bump [`f0ec53c`](https://github.com/tuna-os/iso-builder/commit/f0ec53c) ([#846](https://github.com/tuna-os/iso-builder/pull/846))
- Planned editions: 79, all finished
- Green: 50 (the cell passed)
- Red: 29 (26 gated by the catalog, 3 new findings)
- Browser build: 53 pass, 26 gated
- Live boot: 50 pass, 2 fail, 1 unknown, 26 not run
- Encrypted install and reboot: 1 pass, 1 fail, 77 not measured

A green TunaOS cell proves a browser build and a live boot. It does not prove
an encrypted install or a reboot; this sweep did not measure those for any of
the 77 TunaOS editions. `Catalog qualification` is separate, older evidence
with its own date, and this sweep did not produce it.

## Freshness

This table describes only the commit and the date above. Run a new `run_full`
sweep and update this file:

- after a tacklebox engine bump;
- after a change to the edition list (`e2e/editions.json`);
- at least once per quarter.

Another sweep is due now. After the commit of the latest sweep, `main` got
further tacklebox bumps, in
[`9f9f2dc`](https://github.com/tuna-os/iso-builder/commit/9f9f2dc)
([#868](https://github.com/tuna-os/iso-builder/pull/868)),
[`85aa0a0`](https://github.com/tuna-os/iso-builder/commit/85aa0a0)
([#872](https://github.com/tuna-os/iso-builder/pull/872)) and
[`5a54d8b`](https://github.com/tuna-os/iso-builder/commit/5a54d8b)
([#880](https://github.com/tuna-os/iso-builder/pull/880)). The sweep does not
measure them.
[#126](https://github.com/tuna-os/iso-builder/issues/126) tracks this.

## New findings

These 3 editions failed although the catalog gate did not refuse them. In all
three, the browser build passed and the `verify-guest` step failed. Later looks
at the diagnostics established why `bonito:niri` and `skipjack:xfce` stayed blank
in this sweep, and how the `ublue-os/aurora:stable` login was refused.
`bonito:niri` has since passed on the GPU runner, and `ublue-os/aurora:stable`
has since passed too. The errors come from each job's
failure summary. Each finding has its own issue:
[#876](https://github.com/tuna-os/iso-builder/issues/876) for `ublue-os/aurora:stable`,
[#877](https://github.com/tuna-os/iso-builder/issues/877) for `bonito:niri` and
[#878](https://github.com/tuna-os/iso-builder/issues/878) for `skipjack:xfce`.

- `ublue-os/aurora:stable` (`aurora-stable`, 9.4 GiB ISO): SELinux denied sshd
  access to the credential copy of the harness key. The harness reported `ERROR: SSH not available`, after
  `tcp: kex_exchange_identification: read: Connection reset by peer` and
  `vsock: root@e2e-vsock: Permission denied (publickey,gssapi-keyex,gss` (cut off
  in the summary). The serial log has
  `[FAILED] Failed to start bootloader-update.service - Update bootloader on boot.`
  This edition passed in [run 51581900579](#aurora-run-51581900579).
  [Run 53127828124](https://github.com/tuna-os/iso-builder/actions/runs/53127828124)
  on `main` showed that the guest received the `ssh.authorized_keys.root` and
  `ssh.ephemeral-authorized_keys-all` credentials. SELinux logged
  `avc: denied { getattr }` for `sshd-session` on
  `/run/credentials/sshd@.../ssh.ephemeral-authorized_keys-all`. The journal also
  had `Failed to open path '/root/.ssh': No such file or directory`. The login was
  refused with `Permission denied`. The harness now also writes the key under
  `/var/roothome` ([#891](https://github.com/tuna-os/iso-builder/pull/891)). The
  cell is green on `main` in the later
  [run 53137359832](https://github.com/tuna-os/iso-builder/actions/runs/53137359832)
  (2027-01-01, `only=aurora-stable`, commit
  [`1cf78d3`](https://github.com/tuna-os/iso-builder/commit/1cf78d39bcf343179f2aee1de8bf7f7f1269a1d2)):
  both the ISO build and the `verify-guest` step passed. This run is not part of
  any full sweep's totals.
  Issue: [#876](https://github.com/tuna-os/iso-builder/issues/876).
- `bonito:niri` (`bonito-niri`, 12.9 GiB ISO): on the hosted runner niri had
  no renderer. The cell is green on `main` in the later GPU-runner
  [run 53130187066](https://github.com/tuna-os/iso-builder/actions/runs/53130187066),
  which shows a painted niri session with the installer. In this sweep the
  harness reported `ERROR: live session never painted — nothing to drive`. The
  green result in the [2026-12-22 sweep](#the-2026-12-22-sweep) does not show a
  painted session. See the
  [diagnosis](#bonito-niri-failures-in-runs-53055952533-and-53121706345).
  Issue: [#877](https://github.com/tuna-os/iso-builder/issues/877).
- `skipjack:xfce` (`skipjack-xfce`, 10.2 GiB ISO): the XFCE compositor, xfwl4,
  refused the guest's software EGL renderer (no virgl on the hosted runner), so
  the screen stayed blank. The
  harness reported `ERROR: live session never painted — nothing to drive`. The
  cell passed in a later run, but that run did not paint a session either. See
  the [diagnosis](#skipjack-xfce-failure-in-run-53055952533)
  ([#878](https://github.com/tuna-os/iso-builder/issues/878)).

## The 2026-12-22 sweep

- Date (UTC): 2026-12-22 to 2026-12-23
- Run: [51069906969](https://github.com/tuna-os/iso-builder/actions/runs/51069906969) (`workflow_dispatch` on `main`)
- Commit: [`0f94744500ebe414009ef36ba571e05dab301fe8`](https://github.com/tuna-os/iso-builder/commit/0f94744500ebe414009ef36ba571e05dab301fe8)
- Planned editions: 79, all finished
- Green: 48. Red: 31 (26 gated by the catalog, 5 new findings).

These 5 editions failed although the catalog gate did not refuse them. The
causes were not established by that sweep, and only the
`projectbluefin/dakota:stable` cause was established later; for
`ublue-os/aurora:stable`, a later run shows a likely one.

- `marlin:niri`: the browser build passed (12.1 GiB ISO); the live boot (guest) step failed with exit code 2.
- `yellowfin:gnome-nvidia`: the browser build failed, with no ISO on disk; the live boot did not run.
- `marlin:kde-nvidia`: the browser build failed, with no ISO on disk; the live boot did not run.
- `projectbluefin/dakota:stable`: the browser build failed, with no ISO on disk; the live boot did not run.
  A diagnostic re-run ([51271204542](https://github.com/tuna-os/iso-builder/actions/runs/51271204542))
  showed the cause: the app requested a live-source receipt for a custom image,
  which has no live overlay, so the engine refused the build
  ([#822](https://github.com/tuna-os/iso-builder/issues/822)).
- `ublue-os/aurora:stable`: the browser build failed, with no ISO on disk; the live boot did not run.
  A re-run on `main` ([51273148225](https://github.com/tuna-os/iso-builder/actions/runs/51273148225))
  reached the 20-minute inspect limit while layers were still being processed
  (part 216 of 256). That sweep did not capture its own error, so the same cause
  is likely but not proven
  ([#823](https://github.com/tuna-os/iso-builder/issues/823)). It passed later:
  see the [aurora run](#aurora-run-51581900579).

## Re-run of the 5 findings

- Date (UTC): 2026-12-23
- Run: [51269643000](https://github.com/tuna-os/iso-builder/actions/runs/51269643000) (`workflow_dispatch` on `main`)
- Green: 2. Red: 3.

This run is not part of the 2026-12-22 sweep's totals. The two green cells prove a browser build and a live boot, not an
encrypted install or a reboot. Why they passed this time is not established.

- `marlin:kde-nvidia`: green.
- `yellowfin:gnome-nvidia`: green.
- `marlin:niri`: red. The browser build passed (12.1 GiB ISO); the guest check
  failed again with exit code 2. The [README](../README.md#where-the-guest-runs-runner)
  directs niri cells to `runner=karnataka-gpu`, because the hosted runners have
  no GPU, so the next measurement belongs there. The missing GPU is a likely
  explanation, not a proven one: `bonito:niri` passed on the hosted runner in
  the 2026-12-22 sweep (a later [diagnosis](#bonito-niri-failures-in-runs-53055952533-and-53121706345)
  shows that this pass had a black screen). `marlin:niri` passed later: see the
  [follow-up run](#follow-up-run-of-2-findings).
- `ublue-os/aurora:stable`: red. The browser build reached the fixed 20-minute
  inspect limit at `Downloading the system (part 221 of 256)`. The 5-minute stall
  watchdog had not fired, so the evidence points to slow progress, not a dead
  engine. Inspect may now take 40 minutes, within the same 90-minute total for
  inspect and build. The cell passed later: see the
  [aurora run](#aurora-run-51581900579).
- `projectbluefin/dakota:stable`: red. It failed again; the cause was not
  established in this run. After
  [#828](https://github.com/tuna-os/iso-builder/pull/828), a later run on `main`
  ([51315999770](https://github.com/tuna-os/iso-builder/actions/runs/51315999770),
  2026-12-23) passed the browser build (9.5 GiB ISO). The live boot then failed
  because `/sysroot` did not mount, so the run reached no LUKS install or reboot.
  The cause of the mount failure is not established
  ([#822](https://github.com/tuna-os/iso-builder/issues/822)).

## Follow-up run of 2 findings

- Date (UTC): 2026-12-23
- Run: [51331332397](https://github.com/tuna-os/iso-builder/actions/runs/51331332397) (`workflow_dispatch` on `main`)
- Green: 1. Red: 1.

This run is not part of the 2026-12-22 sweep's totals.

- `marlin:niri`: green. This proves a browser build and a live boot only, not an
  encrypted install or a reboot. Why it passed this time is not established.
- `projectbluefin/dakota:stable`: red. The browser build passed (9.5 GiB ISO).
  The guest step failed with `ERROR: readiness marker not seen within 900s`. The
  log shows `Failed to mount sysroot.mount - /sysroot` and then
  `Dependency failed for bootc-root-setup.service`. This is the same `/sysroot`
  symptom as in run
  [51315999770](https://github.com/tuna-os/iso-builder/actions/runs/51315999770).
  The cause is still not established
  ([#822](https://github.com/tuna-os/iso-builder/issues/822)). The run started
  before [#830](https://github.com/tuna-os/iso-builder/pull/830) merged, so its
  failure summary has no `serial:` lines.

## Aurora run 51581900579

- Date (UTC): 2026-12-24
- Run: [51581900579](https://github.com/tuna-os/iso-builder/actions/runs/51581900579) (`ci.yml` on `main`)
- Commit: [`009a9a016ee2e936364fd25f115c5d671ebcfe0e`](https://github.com/tuna-os/iso-builder/commit/009a9a016ee2e936364fd25f115c5d671ebcfe0e)
- Green: `ublue-os/aurora:stable` (`aurora-stable`).

This run is not part of any full sweep's totals. `aurora-stable` is a `qualify: false` reference cell, so its guest step
installs with LUKS and reboots the installed system (`full-guest-verify` in the
[justfile](../justfile)). The run is older than the tacklebox bump
[`f0ec53c`](https://github.com/tuna-os/iso-builder/commit/f0ec53c)
([#846](https://github.com/tuna-os/iso-builder/pull/846)), so it does not
measure the current engine.

## Run after the tacklebox bump

- Date (UTC): 2026-12-30
- Run: [52769435925](https://github.com/tuna-os/iso-builder/actions/runs/52769435925) (`workflow_dispatch` on `main`),
  after [#846](https://github.com/tuna-os/iso-builder/pull/846) (commit
  [`f0ec53c`](https://github.com/tuna-os/iso-builder/commit/f0ec53c), the tacklebox bump) merged
- Green: 1. Red: 1.

This run is not part of any full sweep's totals.

- `yellowfin:gnome` (`yellowfin-gnome`): the full-matrix cell was green. This
  proves a browser build and a live boot only, not an encrypted install or a
  reboot.
- `projectbluefin/dakota:stable` (`bluefin-dakota`): red at the `verify-guest`
  step. The browser build passed (9.5 GiB ISO). The failure was open at the time
  of this run
  ([#822](https://github.com/tuna-os/iso-builder/issues/822)); it later had a
  documented exception, which
  [has ended](#the-bluefin-dakota-exception-has-ended). See
  [the diagnosis](#dakota-ssh-failure-in-run-52769435925).

### Dakota SSH failure in run 52769435925

This comes from the `full-bluefin-dakota-diag` artifact of the run. The cell was
not measured again for this diagnosis.

The failed boot is the live system, before any install. The harness reported
`ERROR: SSH not available`, from the first SSH wait in `run_install`. The
artifact agrees:

- `luks-evidence.log` holds only `TUNAOS_LUKS_E2E_INSTALL_STARTED luks=1`. The
  harness writes that line just before the SSH wait.
- `serial.log` holds one boot and no `bootc install` output. There is no
  `installed-serial.log`. The `installed-login` and later frames are missing
  because no install ran.

The live boot itself came up. `10-ready.png` shows the "Welcome to Bluefin"
dialog, and `serial.log` has:

```text
[  OK  ] Listening on sshd-unix-local.socke…temd-ssh-generator, AF_UNIX Local).
[  OK  ] Listening on sshd-vsock.socket - O… (systemd-ssh-generator, AF_VSOCK).
[  OK  ] Reached target ssh-access.target - SSH Access Available.
[FAILED] Failed to start dakota-secure-boot… chain on the EFI system partition.
[   18.796932] sh[1950]: TBOX_LIVE_READY uptime=18.79
Try contacting this VM's SSH server via 'ssh vsock%3222' from host.
bluefin login:
```

- Proven: the guest had an AF_VSOCK SSH listener, and its CID, 3222, is the one
  the harness sets for its vsock fallback (SSH port 2222 plus 1000).
- Proven: `dakota-secure-boot-update.service` failed in the live boot. It is the
  only `[FAILED]` line. The boot continued to a login prompt. Nothing shows that
  this failure caused the SSH failure.
- Not proven: why SSH failed. `serial.log` has no line about an SSH connection
  or about the import of the SMBIOS credentials
  (`ssh.authorized_keys.root`, `ssh.ephemeral-authorized_keys-all`). That
  absence does not show whether either happened. The client errors went only to
  the harness output, which the artifact did not contain.
- Not established: whether the fault is in this repository's harness or in the
  Dakota image.

Next measurement: a `run_full=true`, `only=bluefin-dakota` run on `main`. The
artifact now holds the harness output as
`luks-verify-bluefin-dakota/guest-verify.log`. Read its `vsock SSH fallback`
line, its `ERROR: SSH check failed:` lines (the `tcp:` and `vsock:` reasons) and
the `ssh -vvv` output. That `ssh -vvv` attempt uses TCP only, so the `vsock:`
reason is the one that describes the fallback.

The run got further than
[51331332397](https://github.com/tuna-os/iso-builder/actions/runs/51331332397),
which stopped on the `/sysroot` mount failure. It is not proven that the
tacklebox bump caused that change.

### Dakota SSH failure in run 52789406680

[52789406680](https://github.com/tuna-os/iso-builder/actions/runs/52789406680)
(2026-12-30, `ci.yml` on `main`, `run_full=true`, `only=bluefin-dakota`) built
the 9.5 GiB ISO, booted the live system and failed again at `verify-guest`,
before any install. Its artifact holds the harness output,
`guest-verify.log`:

```text
==> vsock SSH fallback armed (guest-cid=3222)
ERROR: SSH check failed: tcp: kex_exchange_identification: read: Connection reset by peer Connection reset by 127.0.0.1 port 2222  | vsock: Connection closed by UNKNOWN port 65535
ERROR: SSH not available
```

Every attempt gave the `vsock:` reason `Connection closed by UNKNOWN port 65535`
but one, which said `Connection timed out during banner exchange`. The `tcp:`
reason was a reset or a close, which is expected on an image with no TCP sshd.
The `ssh -vvv` output covers TCP only. `serial.log` shows
`Listening on sshd-vsock.socket`, then
`Try contacting this VM's SSH server via 'ssh vsock%3222' from host.`, and no
line from an sshd instance.

- Proven: the harness armed the fallback with the CID that the guest announced,
  and no SSH login succeeded on either transport.
- Likely, not proven: the guest accepted the vsock connection and closed it
  before sshd sent its banner. A `socat` that cannot connect prints an error,
  and the client errors hold none.
- Not established: why it closed, and so whether the fault is in this
  repository's harness, the Dakota image or tacklebox. The reason would be in
  the guest journal, which this serial console does not carry.

Next measurement: the same dispatch on `main`. The harness now asks the guest to
forward its journal over vsock (the `journal.forward_to_socket` SMBIOS
credential) and keeps it as `guest-journal.export` in the diagnostics artifact.
When SSH fails, `guest-verify.log` also lists the sshd messages: read the lines
under `guest-side sshd messages from guest-journal.export`. If there are none,
search the file for `sshd-vsock`. An absent or empty file means the guest did
not forward its journal.

### Dakota host keys in run 52806477808

[52806477808](https://github.com/tuna-os/iso-builder/actions/runs/52806477808)
(`ci.yml` on `main`, `run_full=true`, `only=bluefin-dakota`) failed again at
`verify-guest`, before any install. `guest-verify.log` still ends in
`ERROR: SSH not available`, and this time it holds the guest's own reason:

```text
Starting sshd-generated@25-4172-3222:22-2:1748974165.service - OpenSSH Per-Connection Server Daemon (vsock:2:1748974165)...
sshd: no hostkeys available -- exiting.
sshd-generated@25-4172-3222:22-2:1748974165.service: Deactivated successfully.
```

`guest-journal.export` has that sshd line 30 times. It also shows that the
guest runs systemd 262.2, that it
`Received regular credentials: journal.forward_to_socket, ssh.authorized_keys.root, ssh.ephemeral-authorized_keys-all, tunaos.e2e`,
and that the server is `/usr/bin/sshd -i`.

- Proven: the vsock connection reached sshd in the guest, and sshd exited
  because it had no host key.
- Proven: the guest imported the harness's SSH credentials.
- Likely, not proven: the Dakota image ships no host key and only its
  `sshd.service` path would generate one, which the generated per-connection
  units do not use. The journal shows no key generation.
- Not proven: that `dakota-secure-boot-update.service`, which failed again, is
  unrelated. Nothing connects it to SSH.

The harness now passes one more SMBIOS credential,
`systemd.unit-dropin.sshd-vsock.socket`, which makes the socket run
`ssh-keygen -A` before it listens. It creates only missing keys, in the guest
that the harness boots, and changes no LUKS or reboot check. Run
[52820575630](#dakota-install-failure-in-run-52820575630) was the first to show
that the login then succeeded.

### Dakota install failure in run 52820575630

[52820575630](https://github.com/tuna-os/iso-builder/actions/runs/52820575630)
(`ci.yml` on `main`, `run_full=true`, `only=bluefin-dakota`), after the host key
fix. The fix worked: the harness reached the live system over SSH. The install
then failed:

```text
Bootloader: systemd
error: Installing to disk: bootupd is required for ostree-based installs
```

The generic install path (`run_install_generic`) ran `bootc install to-disk`
without probing the image backend. It now runs the same probe as the fisherman
path on the pulled image. For a composefs-native image it adds
`--composefs-backend --bootloader systemd`, and for a sealed image
`--filesystem ext4`. In full sweep
[53055952533](https://github.com/tuna-os/iso-builder/actions/runs/53055952533),
`bluefin-dakota` then passed the LUKS install and reboot.

## Skipjack XFCE failure in run 53055952533

For [#878](https://github.com/tuna-os/iso-builder/issues/878), from the
`full-skipjack-xfce-diag` artifacts of two runs. Both guests report
`IMAGE_VERSION=xfce-139dcd8`, and both ran on a hosted runner with
`-vga virtio headless (virgl unavailable)`.

| Run | Commit | tacklebox | Cell result |
|---|---|---|---|
| [53055952533](https://github.com/tuna-os/iso-builder/actions/runs/53055952533) (the latest full sweep) | `80a1e67` | `d5324fb` | red |
| [53122953046](https://github.com/tuna-os/iso-builder/actions/runs/53122953046) (`only=skipjack-xfce`) | `5a54d8b` | `2284b04` | green |

**The cell is green in the later run, but neither run shows a painted desktop.**
No documented exception is added.

### Proven: xfwl4 could not draw, in both runs

The guest journal of the green run has, at 10:34:31:

```text
INFO xfwl4::backend::udev: Using renderD128 as primary GPU
WARN xfwl4::backend::udev::device: failed to initialize gpu err=NoRenderNode
ERROR xfwl4: Failed to initialize primary GPU node
```

The name `NoRenderNode` does not mean that `/dev/dri/renderD128` was missing:
xfwl4 selected that node, as the first line shows. In
[xfwl4's `device.rs`](https://gitlab.xfce.org/xfce/xfwl4/-/blob/main/src/backend/udev/device.rs),
the warning's code path returns this error when the EGL device is a software
renderer. Here that follows from the guest having no virgl. This reading comes
from the upstream `main` source, not from the version packaged in the image.

The red run's journal has the same three messages. In both, greetd then repeats
`error: check_children: greeter exited without creating a session` and ends with
`greetd.service: Failed with result 'start-limit-hit'`, at 75.3 s (red) and
15.0 s (green) after the kernel started. The `10-ready` frames of the two runs
are byte-identical and all black (standard deviation 0). In the green run, all
seven walkthrough frames are blank too, and the `live-desktop` checkpoint
reports `outcome: unsupported (no-virgl)`.

The [README](../README.md#where-the-guest-runs-runner) describes this limit of
hosted runners.

### Proven: why one run was green

The harness takes `00-boot` 5 s after QEMU starts, then waits up to 120 s for a
frame with a standard deviation above 0.02.

- Green run: the GRUB menu was still on the screen. The log says
  `10-ready painted on attempt 1 (stddev=0.0893801)`. The harness then saw
  boot loader text and waited for the session. Every later frame was blank. That
  wait does not fail the run when it times out, so the log then says
  `live session painted`.
- Red run: GRUB had gone. `00-boot` shows only `` Booting `Skipjack (live)' ``
  and a cursor (0.0159). No frame passed, so the cell failed after
  `10-ready still blank after 120s`.

So the green result is a false pass of the paint check in
[`harness/scripts/iso-e2e.sh`](../harness/scripts/iso-e2e.sh) (`published`
mode): a GRUB frame satisfies it. This is a fault in this repository's harness.
This record does not change it. The walkthrough is advisory and did not fail the
cell.

### Seen in the logs, but not the cause of the blank screen

- A 60 s early-boot stall, in the red run only:
  `Startup finished in 604ms (kernel) + 1min 1.820s (initrd) + 7.432s (userspace)`,
  against `554ms (kernel) + 1.603s (initrd) + 6.966s (userspace)` in the green
  run. greetd failed after boot in both.
- `dracut Warning: Tacklebox: cannot mount live device /dev/disk/by-label/TUNAOS`
  appears four times in both runs, and both then mounted `/sysroot`.
- `bootloader-update.service` failed in both runs.

### Not proven

- That [`cfc70ce`](https://github.com/tuna-os/iso-builder/pull/872), which
  removes a `udevadm control --reload` call that waits 60 s, is what removed the
  stall. The timing fits, but the logs do not name the call.
- That the engine bump changed which frame the harness caught. The stall is
  after GRUB, and the capture is timed from the start of QEMU.
- That xfwl4 draws under virgl. Neither run had it. A run of `ci.yml` with
  `run_full=true`, `only=skipjack-xfce` and `runner=karnataka-gpu` would settle
  this (see [runners](../README.md#where-the-guest-runs-runner)).
- Whether the pass in the [2026-12-22 sweep](#the-2026-12-22-sweep), or other
  green cells, also passed the paint check on a GRUB frame. Their artifacts were
  not read for this record.

## Bonito niri failures in runs 53055952533 and 53121706345

For [#877](https://github.com/tuna-os/iso-builder/issues/877), from the
`full-bonito-niri-diag` artifacts of four runs, including the later green run
53130187066. All four built from the same
source image (`bonito:niri`, `sha256:07b17beacc9b…`, `IMAGE_VERSION=niri-e2e41cd`).

| Run | Commit | Runner and display | Result |
|---|---|---|---|
| [51069906969](https://github.com/tuna-os/iso-builder/actions/runs/51069906969) (baseline) | `0f94744` | hosted, no virgl | green |
| [53055952533](https://github.com/tuna-os/iso-builder/actions/runs/53055952533) | `80a1e67` | hosted, `-vga virtio` | red |
| [53121706345](https://github.com/tuna-os/iso-builder/actions/runs/53121706345) | `5a54d8b` | `tuna-iso-gpu`, `virtio-vga-gl` | red |
| [53130187066](https://github.com/tuna-os/iso-builder/actions/runs/53130187066) | `66ca15e` | GPU runner, `virtio-vga-gl` | green |

**The cell is green on `main` as of run 53130187066.** No exception is needed.

### GPU runner with VNC capture: niri painted

Run 53130187066 built from `bonito:niri` at
`sha256:07b17beacc9b71db0f4c30b6f877fa79df9e4e08c65b50fd39f874c8a36e2ad3`
(`linux/amd64` manifest `sha256:650a61acb54f…`), at commit
[`66ca15e`](https://github.com/tuna-os/iso-builder/commit/66ca15edd5d3a469f8ef77515527e09f5e68c06d).

- Display: the harness log says `GPU: virgl (virtio-vga-gl + egl-headless
  /dev/dri/renderD128 + vnc surface)`. The artifact does not record the runner
  label. Hosted runners have no virgl, so this was the GPU runner.
- Capture: `vncdo` over VNC, for both `00-boot` and `10-ready`.
- Screen: `00-boot` shows only the boot loader's `` Booting `Bonito (live)' ``.
  `10-ready` first painted on the third attempt. The final frame shows the niri
  wallpaper, the `Bonito Installer` window at `Step 1 of 9 · Welcome`, and niri's
  `Important Hotkeys` overlay (standard deviation 0.321).
- Checkpoints: `live-desktop` passed, with pixel checks enforced.
  `installed-login` and the three optional `installed-*` or TPM checkpoints
  reported `frame-missing`, because this cell installs nothing. The one enforced
  failure, `installed-login`, is a warning and does not fail the cell.
- Walkthrough: **it captured no frames** (2 assertions passed, 9 failed). It is
  advisory. This run therefore shows the installer's first screen only, not that
  the installer responds to input.

The overlay shows `(not bound)` for each of its hotkeys. This record does not
establish why.

The run shows two faults in
[`harness/scripts/iso-e2e.sh`](../harness/scripts/iso-e2e.sh) (`published`
mode). Neither failed the cell, and this record does not change them:

- The walkthrough gets no `--vnc` option, so it looks for `walkthrough/vnc.sock`.
  QEMU's socket is `vnc.sock` in the directory above.
- The wait for the boot loader to go reads `10-ready.ppm`. A VNC capture writes
  only `10-ready.png`, so the log repeats `still on the bootloader` until the
  240 s cap, although the frame is painted.

### Screen

The `10-ready` frame of the first three runs is black except for the boot loader's
`` Booting `Bonito (live)' `` and a cursor (standard deviation 0.0151, below the
0.02 paint threshold).

The baseline was green without a painted session. Its first capture, `00-boot`,
still showed the GRUB menu. That frame is not blank, so the evidence indicates
that it passed the paint gate. Its seven walkthrough frames were all blank. The
checkpoint reported `outcome: unsupported (no-virgl)`, and the walkthrough is
advisory. The two red runs captured `00-boot` after GRUB had gone, so no frame
passed the gate.

### Hosted runner: niri had no renderer

The guest journal of run 53055952533 shows that `greetd` opened the
`liveuser` session, and that `niri.service` and the installer
(`app-flatpak-org.tunaos.InstallerNiri`) started. niri then logged:

```text
using as the render node: "/dev/dri/renderD128"
adding device: 57857 "/dev/dri/card1"
failed to initialize renderer, falling back to primary gpu: software EGL renderers are skipped
error adding primary node device, display-only devices may not work: no allocator available for device
```

Later it repeated `error doing early import: Error::DeviceMissing`. The journal
records no OOM kill or core dump, and niri was still logging when it ended. So
on this runner niri ran but could not draw. This is the limit that the
[README](../README.md#where-the-guest-runs-runner) describes for hosted runners.
The baseline and run 53121706345 kept no guest journal. The baseline used the same kind of
display and showed the same black screen.

### The earlier GPU run: its frames do not show what niri drew

The harness configured a virgl device (`GPU: virgl (virtio-vga-gl + egl-headless
/dev/dri/renderD128 + vnc surface)`). The serial log has no kernel, DRM or niri
lines, and the run had no guest journal (`no writable /dev/vhost-vsock`). So the
artifact does not confirm which display device the guest got, or whether niri
drew.

The frames cannot settle it. The harness captured them with QEMU `screendump`,
which does not read a GL screen. The VNC client that does, `vncdo`, was installed
only by the strict guest route, not by `full-guest-verify`. Both
`10-ready.ppm` files from the red runs are byte-identical, although one guest had
virgl and the other had none.

`full-guest-verify` now installs `vncdo` on a runner with a render node. With
it, run 53130187066 captured a painted session from the same source image. So a
black `screendump` frame does not show that the guest failed to draw. The guest
of run 53121706345 was not itself observed.

### Not the cause

The baseline has all of these too, and so does the green run 53130187066:

- `bootloader-update.service` failed.
- `boot.bls` failed: the live medium has no boot loader entries under `/boot`,
  `/boot/efi`, `/efi` or an unmounted ESP.
- `desktop.niri.greeter` failed as `verify-dms-greeter exited 0`. The check
  skipped itself because the greeter is `systemd-cat`, not DMS
  (`reason=greeter-not-dms`).

## What is still open

- A new `run_full` sweep is due after the later tacklebox bumps (see
  [Freshness](#freshness)). [#126](https://github.com/tuna-os/iso-builder/issues/126)
  tracks it.
- The 26 [gated editions](#gated-by-the-catalog) stay gated until each has a
  qualification receipt. This is not a pass and not an approved exception.
  [#833](https://github.com/tuna-os/iso-builder/issues/833) covers the strict
  measurement of `guppy:gnome`.
- These runs did not measure encrypted install and reboot for any of the 77
  TunaOS editions, so it is not established for current `main`. Only a
  `strict_roundtrip_test` run with `strict_install_mode=both` measures it, one
  edition per run. For older evidence, see the
  [catalog receipts](#encrypted-install-and-reboot-catalog-receipts).
  The [qualification plan](qualification-plan.md) batches the editions that
  have no direct receipt.

## Encrypted install and reboot: catalog receipts

This section comes from `app/public/catalog-snapshot.json`: the `linux/amd64`
targets that match the 77 TunaOS refs in `e2e/editions.json`.

A direct receipt requires a plain leg and a LUKS leg, each with a cold boot and
a warm boot
([`build-qualification-receipt.py`](../scripts/build-qualification-receipt.py)).

These receipts are older evidence, from before the 2026-12-22 sweep and the
tacklebox bumps. No full sweep produced them, and they do not show that
current `main` passes. The catalog check is
[not cryptographic verification of a receipt](QUALIFICATION.md#incomplete-catalog-provenance).

| Receipt | Editions |
|---|---|
| Direct | 41 |
| Inherited only (not counted as measured) | 10 |
| None | 26 |

### Direct receipt (41)

Status `qualified` with no `inheritedFrom`.

| Edition | `qualifiedAt` |
|---|---|
| `yellowfin:gnome` | 2026-11-08 |
| `bonito:kde` | 2026-11-19 |
| `sailfin:gnome` | 2026-11-12 |
| `flounder:xfce` | 2026-11-14 |
| `flounder-sid:gnome` | 2026-11-14 |
| `grouper:gnome` | 2026-11-12 |
| `marlin:niri` | 2026-11-19 |
| `skipjack:gnome` | 2026-11-11 |
| `albacore:gnome` | 2026-11-15 |
| `marlin:gnome` | 2026-11-06 |
| `bonito:gnome` | 2026-11-06 |
| `bonito-rawhide:gnome` | 2026-11-14 |
| `gurnard:pantheon` | 2026-11-20 |
| `yellowfin:gnome-hwe` | 2026-11-13 |
| `albacore:gnome-hwe` | 2026-11-15 |
| `skipjack:gnome-hwe` | 2026-11-12 |
| `bonito:gnome-hwe` | 2026-11-13 |
| `bonito:cosmic` | 2026-11-13 |
| `marlin:cosmic` | 2026-11-15 |
| `yellowfin:cosmic` | 2026-11-13 |
| `albacore:cosmic` | 2026-11-16 |
| `skipjack:cosmic` | 2026-11-12 |
| `grouper:cosmic` | 2026-11-14 |
| `bonito-rawhide:cosmic` | 2026-11-14 |
| `bonito:niri` | 2026-11-22 |
| `grouper:xfce` | 2026-11-14 |
| `marlin:xfce` | 2026-11-16 |
| `albacore:xfce` | 2026-11-20 |
| `bonito:xfce` | 2026-11-13 |
| `yellowfin:xfce` | 2026-11-20 |
| `skipjack:xfce` | 2026-11-21 |
| `bonito-rawhide:xfce` | 2026-11-14 |
| `flounder-sid:xfce` | 2026-11-14 |
| `yellowfin:kde` | 2026-11-15 |
| `skipjack:kde` | 2026-11-16 |
| `albacore:kde` | 2026-11-16 |
| `marlin:kde` | 2026-11-16 |
| `flounder:kde` | 2026-11-14 |
| `grouper:kde` | 2026-11-14 |
| `bonito-rawhide:kde` | 2026-11-19 |
| `yellowfin:kde-hwe` | 2026-11-16 |

### Inherited receipt only (10)

These editions carry the receipt of another edition. Their own image was not
measured.

| Edition | Inherited from |
|---|---|
| `skipjack:gnome-nvidia` | `skipjack:gnome` |
| `yellowfin:gnome-nvidia` | `yellowfin:gnome` |
| `albacore:gnome-nvidia` | `albacore:gnome` |
| `marlin:gnome-nvidia` | `marlin:gnome` |
| `yellowfin:kde-nvidia` | `yellowfin:kde` |
| `skipjack:kde-nvidia` | `skipjack:kde` |
| `albacore:kde-nvidia` | `albacore:kde` |
| `bonito:kde-nvidia` | `bonito:kde` |
| `marlin:kde-nvidia` | `marlin:kde` |
| `flounder:kde-nvidia` | `flounder:kde` |

### No receipt (26)

`bonito:gnome-nvidia`: `inherited-live-overlay-stale`.

The other 25 are `no-qualification-receipt`:

`grouper:gnome-zfs`, `guppy:gnome`, `marlin:gnome-cachyos`,
`bonito-rawhide:gnome-hwe`, `sailfin:cosmic`, `wahoo:cosmic`,
`hummingbird:cosmic`, `hummingbird:gnome`, `wahoo:gnome`, `yellowfin:niri`,
`albacore:niri`, `skipjack:niri`, `sailfin:niri`, `bonito-rawhide:niri`,
`sailfin:xfce`, `guppy:xfce`, `marlin:pantheon`, `sailfin:kde`,
`flounder-sid:kde`, `guppy:kde`, `wahoo:kde`, `skipjack:kde-hwe`,
`albacore:kde-hwe`, `marlin:kde-cachyos`, `flounder-sid:kde-nvidia`

## The bluefin-dakota exception has ended

The documented exception for `bluefin-dakota`
(`projectbluefin/dakota:stable`,
[#822](https://github.com/tuna-os/iso-builder/issues/822)), dated 2026-12-31,
ended with run
[53055952533](https://github.com/tuna-os/iso-builder/actions/runs/53055952533).
The cell was green: it built the ISO, booted the live system, installed with
LUKS and rebooted the installed system. This does not measure later commits
(see [Freshness](#freshness)).

## Gated by the catalog

The browser app refuses to build an edition that
`app/public/catalog-snapshot.json` does not qualify, so these 26 red cells are
expected. The reason comes from the snapshot.

- `grouper:gnome-zfs`: no-qualification-receipt
- `guppy:gnome`: no-qualification-receipt
- `marlin:gnome-cachyos`: no-qualification-receipt
- `bonito-rawhide:gnome-hwe`: no-qualification-receipt
- `bonito:gnome-nvidia`: inherited-live-overlay-stale
- `sailfin:cosmic`: no-qualification-receipt
- `wahoo:cosmic`: no-qualification-receipt
- `hummingbird:cosmic`: no-qualification-receipt
- `hummingbird:gnome`: no-qualification-receipt
- `wahoo:gnome`: no-qualification-receipt
- `yellowfin:niri`: no-qualification-receipt
- `albacore:niri`: no-qualification-receipt
- `skipjack:niri`: no-qualification-receipt
- `sailfin:niri`: no-qualification-receipt
- `bonito-rawhide:niri`: no-qualification-receipt
- `sailfin:xfce`: no-qualification-receipt
- `guppy:xfce`: no-qualification-receipt
- `marlin:pantheon`: no-qualification-receipt
- `sailfin:kde`: no-qualification-receipt
- `flounder-sid:kde`: no-qualification-receipt
- `guppy:kde`: no-qualification-receipt
- `wahoo:kde`: no-qualification-receipt
- `skipjack:kde-hwe`: no-qualification-receipt
- `albacore:kde-hwe`: no-qualification-receipt
- `marlin:kde-cachyos`: no-qualification-receipt
- `flounder-sid:kde-nvidia`: no-qualification-receipt

## Results

- `gated`: the catalog does not qualify the edition, so the app refused the build.
- `not run`: the cell did not reach this step.
- `not measured`: the sweep does not test this for the edition.
- `not in catalog`: a reference edition, which the catalog does not list.
- `unknown`: one step covers live boot, install and reboot for a reference
  edition. When that step fails, the report cannot say whether the live boot
  passed. The `fail` under `Encrypted install and reboot` is the outcome of the
  whole step; for `aurora-stable`, SSH failed before the install.

`Live boot` is the outcome of the whole guest step. The advisory installer
walkthrough is not in this table. It is in the `full-matrix-report-*` artifact
of the run, which GitHub keeps for 90 days.

| Edition | Browser build | Live boot | Encrypted install and reboot | Catalog qualification |
|---|---|---|---|---|
| `yellowfin:gnome` | pass | pass | not measured | qualified (2026-11-08) |
| `bonito:kde` | pass | pass | not measured | qualified (2026-11-19) |
| `sailfin:gnome` | pass | pass | not measured | qualified (2026-11-12) |
| `flounder:xfce` | pass | pass | not measured | qualified (2026-11-14) |
| `flounder-sid:gnome` | pass | pass | not measured | qualified (2026-11-14) |
| `grouper:gnome` | pass | pass | not measured | qualified (2026-11-12) |
| `grouper:gnome-zfs` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `marlin:niri` | pass | pass | not measured | qualified (2026-11-19) |
| `skipjack:gnome` | pass | pass | not measured | qualified (2026-11-11) |
| `albacore:gnome` | pass | pass | not measured | qualified (2026-11-15) |
| `guppy:gnome` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `marlin:gnome` | pass | pass | not measured | qualified (2026-11-06) |
| `marlin:gnome-cachyos` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `bonito:gnome` | pass | pass | not measured | qualified (2026-11-06) |
| `bonito-rawhide:gnome` | pass | pass | not measured | qualified (2026-11-14) |
| `bonito-rawhide:gnome-hwe` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `gurnard:pantheon` | pass | pass | not measured | qualified (2026-11-20) |
| `skipjack:gnome-nvidia` | pass | pass | not measured | qualified (2026-11-11) |
| `yellowfin:gnome-nvidia` | pass | pass | not measured | qualified (2026-11-08) |
| `albacore:gnome-nvidia` | pass | pass | not measured | qualified (2026-11-15) |
| `bonito:gnome-nvidia` | gated | not run | not measured | unqualified (inherited-live-overlay-stale) |
| `marlin:gnome-nvidia` | pass | pass | not measured | qualified (2026-11-06) |
| `yellowfin:gnome-hwe` | pass | pass | not measured | qualified (2026-11-13) |
| `albacore:gnome-hwe` | pass | pass | not measured | qualified (2026-11-15) |
| `skipjack:gnome-hwe` | pass | pass | not measured | qualified (2026-11-12) |
| `bonito:gnome-hwe` | pass | pass | not measured | qualified (2026-11-13) |
| `bonito:cosmic` | pass | pass | not measured | qualified (2026-11-13) |
| `marlin:cosmic` | pass | pass | not measured | qualified (2026-11-15) |
| `yellowfin:cosmic` | pass | pass | not measured | qualified (2026-11-13) |
| `albacore:cosmic` | pass | pass | not measured | qualified (2026-11-16) |
| `skipjack:cosmic` | pass | pass | not measured | qualified (2026-11-12) |
| `grouper:cosmic` | pass | pass | not measured | qualified (2026-11-14) |
| `sailfin:cosmic` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `bonito-rawhide:cosmic` | pass | pass | not measured | qualified (2026-11-14) |
| `wahoo:cosmic` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `hummingbird:cosmic` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `hummingbird:gnome` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `wahoo:gnome` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `yellowfin:niri` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `albacore:niri` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `skipjack:niri` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `bonito:niri` | pass | fail | not measured | qualified (2026-11-22) |
| `sailfin:niri` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `bonito-rawhide:niri` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `grouper:xfce` | pass | pass | not measured | qualified (2026-11-14) |
| `marlin:xfce` | pass | pass | not measured | qualified (2026-11-16) |
| `sailfin:xfce` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `albacore:xfce` | pass | pass | not measured | qualified (2026-11-20) |
| `bonito:xfce` | pass | pass | not measured | qualified (2026-11-13) |
| `yellowfin:xfce` | pass | pass | not measured | qualified (2026-11-20) |
| `skipjack:xfce` | pass | fail | not measured | qualified (2026-11-21) |
| `guppy:xfce` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `bonito-rawhide:xfce` | pass | pass | not measured | qualified (2026-11-14) |
| `flounder-sid:xfce` | pass | pass | not measured | qualified (2026-11-14) |
| `yellowfin:kde` | pass | pass | not measured | qualified (2026-11-15) |
| `skipjack:kde` | pass | pass | not measured | qualified (2026-11-16) |
| `albacore:kde` | pass | pass | not measured | qualified (2026-11-16) |
| `marlin:kde` | pass | pass | not measured | qualified (2026-11-16) |
| `marlin:pantheon` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `sailfin:kde` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `flounder:kde` | pass | pass | not measured | qualified (2026-11-14) |
| `flounder-sid:kde` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `grouper:kde` | pass | pass | not measured | qualified (2026-11-14) |
| `guppy:kde` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `bonito-rawhide:kde` | pass | pass | not measured | qualified (2026-11-19) |
| `wahoo:kde` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `yellowfin:kde-hwe` | pass | pass | not measured | qualified (2026-11-16) |
| `skipjack:kde-hwe` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `albacore:kde-hwe` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `marlin:kde-cachyos` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `yellowfin:kde-nvidia` | pass | pass | not measured | qualified (2026-11-15) |
| `skipjack:kde-nvidia` | pass | pass | not measured | qualified (2026-11-16) |
| `albacore:kde-nvidia` | pass | pass | not measured | qualified (2026-11-16) |
| `bonito:kde-nvidia` | pass | pass | not measured | qualified (2026-11-19) |
| `marlin:kde-nvidia` | pass | pass | not measured | qualified (2026-11-16) |
| `flounder:kde-nvidia` | pass | pass | not measured | qualified (2026-11-14) |
| `flounder-sid:kde-nvidia` | gated | not run | not measured | unqualified (no-qualification-receipt) |
| `projectbluefin/dakota:stable` | pass | pass | pass | not in catalog |
| `ublue-os/aurora:stable` | pass | unknown | fail | not in catalog |
