"""The generic install path selects `bootc install` options from the image backend (#822).

In run 52820575630 `bootc install to-disk` of the composefs-native Dakota image
failed with `bootupd is required for ostree-based installs`.
"""
from pathlib import Path

import pytest

from test_guest_journal_forward import bash, function

BACKEND_SH = Path(__file__).resolve().parents[1] / 'harness/scripts/lib/backend.sh'


def install(tmp_path, probe_output, probe_status=0):
    """Run run_install_generic against a fake guest, up to the bootc install."""
    ssh = tmp_path / 'ssh'
    ssh.write_text(f'''#!/bin/sh
case "$1" in
*"sh -s"*)
    echo "$1" >"{tmp_path}/probe-command"
    cat >"{tmp_path}/probe-stdin"
    printf '{probe_output}'
    exit {probe_status} ;;
*"bootc install to-disk"*)
    printf '%s' "$1" >"{tmp_path}/install-command"
    exit 1 ;;
esac
''')
    ssh.chmod(0o755)
    result = bash(f'''
set +u
. "{BACKEND_SH}"
qualify_imgref() {{ echo "$1"; }}
record_luks_evidence() {{ :; }}
run_smoke_checks() {{ :; }}
start_guest_heartbeat() {{ :; }}
e2e_phase() {{ :; }}
TBOX_E2E_IMAGE=example.test/image:stable
SERIAL_LOG="{tmp_path}/serial.log"
LUKS=0
GUEST_SSH=("{ssh}")
GUEST_SCP=(false)
{function('run_install_generic')}
run_install_generic || echo "rc=$?"
printf '%s' "$TUNAOS_BACKEND_PROBE_SH" >"{tmp_path}/probe-script"
''')
    assert 'rc=3' in result.stdout
    command = tmp_path / 'install-command'
    words = command.read_text().replace('\\\n', ' ').split() if command.exists() else None
    return words, result.stdout + result.stderr


@pytest.mark.parametrize('backend, sealed, composefs, ext4', [
    ('composefs-native', 0, True, False),
    ('composefs-native', 1, True, True),
    ('ostree', 0, False, False),
    ('ostree', 1, False, True),
    ('unknown', 0, False, False),
    ('unknown', 1, False, False),
])
def test_install_flags_follow_the_probed_backend(tmp_path, backend, sealed, composefs, ext4):
    words, log = install(tmp_path, f'BACKEND={backend}\\nSEALED={sealed}\\n')
    assert ('--composefs-backend' in words) is composefs
    assert ('--bootloader systemd' in ' '.join(words)) is composefs
    assert ('--filesystem ext4' in ' '.join(words)) is ext4
    assert words[-2:] == ['/dev/vda', '2>&1']
    assert f'BACKEND={backend} SEALED={sealed}' in log
    assert ('backend is unknown' in log) is (backend == 'unknown')


def test_the_shared_probe_script_reaches_the_pulled_image_on_stdin(tmp_path):
    install(tmp_path, 'BACKEND=ostree\\nSEALED=0\\n')
    assert (tmp_path / 'probe-command').read_text().strip() == (
        'sudo podman run -i --rm --entrypoint= example.test/image:stable sh -s')
    assert (tmp_path / 'probe-stdin').read_text().rstrip('\n') == (
        tmp_path / 'probe-script').read_text().rstrip('\n')


@pytest.mark.parametrize('output, status', [
    ('', 0),
    ('BACKEND=composefs-native\\nSEALED=0\\n', 125),
])
def test_a_failed_probe_stops_before_the_install(tmp_path, output, status):
    words, log = install(tmp_path, output, status)
    assert words is None
    assert 'ERROR: could not probe' in log
