"""Every guest boot carries the tunaos.e2e system credential.

tunaOS 23df1509f (tunaOS#5193) made the installed-system checks unit,
tunaos-e2e-runtime-checks.service, conditional:

    ConditionCredential=|tunaos.e2e
    ConditionKernelCommandLine=|tunaos.e2e

That unit is what prints TUNAOS_IMAGE_IDENTITY and TUNAOS_BOOT_ID on serial,
and the strict plain leg reads its identity only there (published media ship
no SSH). The harness was copied here from tunaOS 371bd482, two days earlier,
so no boot set the credential. Measured in run 48433823821, marlin:pantheon:
the plain leg booted the installed disk to Initial Setup, printed the desktop
contract, and failed "strict installed system (plain) identity absent from
serial". The LUKS leg passed only because it reached bootc status over SSH.
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

SOURCE = (Path(__file__).parents[1] / "scripts/iso-e2e.sh").read_text()
CREDENTIAL = "type=11,value=io.systemd.credential:tunaos.e2e=1"


def _qemu_invocations() -> list[str]:
    """Each `"$QEMU" ...` guest boot, joined across its continuation lines."""
    lines = SOURCE.splitlines()
    calls = []
    for i, line in enumerate(lines):
        if not re.match(r'\s*"\$QEMU"\s', line + " ") or "-device help" in line:
            continue
        call = [line]
        j = i
        while lines[j].rstrip().endswith("\\"):
            j += 1
            call.append(lines[j])
        calls.append("\n".join(call))
    return calls


def test_the_credential_is_the_one_the_image_conditions_on():
    match = re.search(r"^E2E_CREDENTIAL_ARGS=\((.*)\)$", SOURCE, re.M)
    assert match, "E2E_CREDENTIAL_ARGS must be defined at top level"
    assert match.group(1) == f'-smbios "{CREDENTIAL}"'


def test_the_search_finds_every_boot_we_know_about():
    names = " ".join(_qemu_invocations())
    # live ISO, generic + LUKS installed boots, strict installed boot, disk image
    for name in ('"tunaos-iso-e2e"', '"tunaos-iso-e2e-installed"',
                 '"tunaos-strict-offline-gui"', '"tunaos-disk-e2e"'):
        assert name in names
    assert len(_qemu_invocations()) >= 7


def test_every_qemu_boot_passes_the_credential():
    missing = [call.splitlines()[0].strip()[:120] for call in _qemu_invocations()
               if '"${E2E_CREDENTIAL_ARGS[@]}"' not in call]
    assert not missing, missing


def _function(name: str) -> str:
    return name + "() {" + SOURCE.split(name + "() {", 1)[1].split("\n}\n", 1)[0] + "\n}\n"


def test_strict_installed_boot_argv_carries_the_credential(tmp_path):
    argv = tmp_path / "argv"
    qemu = tmp_path / "qemu"
    qemu.write_text(
        "#!/bin/bash\n"
        f'printf "%s\\n" "$@" >"{argv}"\n'
        'while [[ $# -gt 0 ]]; do [[ "$1" == -pidfile ]] && echo $$ >"$2"; shift; done\n'
    )
    qemu.chmod(0o700)
    top = re.search(r"^E2E_CREDENTIAL_ARGS=\(.*\)$", SOURCE, re.M).group(0)
    harness = top + "\n" + _function("strict_launch_installed") + r'''
candidate_require_no_injected_access() { :; }
strict_require_vm_stopped() { :; }
reset_qemu_sockets() { :; }
strict_offline_verify_netdev() { :; }
strict_offline_assert_iso_detached() { :; }
kill() { return 0; }
E2E_SERIAL_ARGS=(-serial null)
QEMU_GPU_ARGS=(-display none)
VSOCK_ARGS=()
strict_launch_installed "$OUTPUT_DIR/disk.qcow2" "" installed-plain-cold
'''
    result = subprocess.run(
        ["bash", "-c", harness],
        env={**os.environ, "QEMU": str(qemu), "OUTPUT_DIR": str(tmp_path),
             "QEMU_PIDFILE": str(tmp_path / "qemu.pid"), "MONITOR_SOCK": str(tmp_path / "mon")},
        capture_output=True, text=True, check=False, timeout=10,
    )
    assert result.returncode == 0, result.stderr
    args = argv.read_text().splitlines()
    assert CREDENTIAL in args
    assert args[args.index(CREDENTIAL) - 1] == "-smbios"
    # The credential is not a kernel argument: the boot stays unmodified.
    assert not any("tunaos.e2e" in a for a in args if a != CREDENTIAL)


def test_plain_identity_failure_keeps_its_serial_without_feeding_later_gates(tmp_path):
    (tmp_path / "strict-plain-disk.qcow2").touch()
    resolver = tmp_path / "published-image-ref.sh"
    resolver.write_text("#!/bin/sh\necho ghcr.io/tuna-os/marlin:pantheon\n")
    resolver.chmod(0o700)
    src = (Path(__file__).parents[1] / "scripts/iso-e2e.sh").read_text()
    body = src[src.index("verify_strict_installed_boot() {"): src.index("emit_qualification_evidence() {")]
    harness = body + r"""
boot_failed_on_serial() { return 1; }
strict_launch_installed() { printf '%s\n' 'TUNAOS_DESKTOP_CONTRACT_OK desktop=pantheon' >>"$SERIAL_LOG"; }
strict_poweroff_installed() { :; }
screenshot() { :; }
FAKE_NOW=1000
date() { echo "$FAKE_NOW"; }
sleep() { FAKE_NOW=$((FAKE_NOW + $1)); }
verify_strict_installed_boot plain
"""
    result = subprocess.run(
        ["bash", "-c", harness],
        env={**os.environ, "OUTPUT_DIR": str(tmp_path), "SCRIPT_DIR": str(tmp_path),
             "SERIAL_LOG": str(tmp_path / "serial.log"), "TIMEOUT": "120",
             "QEMU_PIDFILE": str(tmp_path / "qemu.pid")},
        capture_output=True, text=True, check=False, timeout=10,
    )
    assert result.returncode == 1, result.stderr
    assert "identity absent from serial" in result.stderr
    assert not (tmp_path / "strict-plain-installed-serial.log").exists()
    kept = tmp_path / "strict-plain-installed-failed-serial.log"
    assert "TUNAOS_DESKTOP_CONTRACT_OK" in kept.read_text()
