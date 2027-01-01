"""The vsock fallback gives a keyless guest sshd its host keys (#822).

In run 52806477808 every vsock login to the live Dakota system ended with
`sshd: no hostkeys available -- exiting.`: the sockets that systemd-ssh-generator
makes start `sshd -i`, and nothing on that image had generated a host key.
"""
import base64
import os
import shutil
import stat
import subprocess
from pathlib import Path

import pytest

from test_guest_journal_forward import function

PREFIX = 'type=11,value=io.systemd.credential.binary:systemd.unit-dropin.sshd-vsock.socket='


def armed_vsock_args(tmp_path):
    bins = tmp_path / 'bin'
    bins.mkdir()
    (bins / 'socat').write_text(
        '#!/bin/sh\n[ "$1" = -V ] && echo "#define WITH_VSOCK 1"\nexit 0\n')
    (bins / 'ssh-keygen').write_text(
        '#!/bin/sh\nwhile [ "$1" != -f ]; do shift; done\necho key >"$2"; echo pub >"$2.pub"\n')
    for stub in bins.iterdir():
        stub.chmod(0o755)
    device = tmp_path / 'vhost-vsock'
    device.touch()
    setup = function('setup_vsock').replace('/dev/vhost-vsock', str(device))
    return subprocess.run(['bash', '-euo', 'pipefail', '-c', f'''
PATH="{bins}:$PATH"
OUTPUT_DIR="{tmp_path}"
VSOCK_CID=3222
VSOCK_SSH_KEY="$OUTPUT_DIR/key"
GUEST_JOURNAL="$OUTPUT_DIR/guest-journal.export"
VSOCK_ARGS=()
{setup}
setup_vsock
wait
printf '%s\\n' "${{VSOCK_ARGS[@]}}"
'''], text=True, capture_output=True, timeout=30, check=True).stdout


def test_armed_vsock_generates_host_keys_before_the_socket_listens(tmp_path):
    out = armed_vsock_args(tmp_path)
    dropins = [line[len(PREFIX):] for line in out.splitlines() if line.startswith(PREFIX)]
    assert len(dropins) == 1
    # A socket's ExecStartPre has no connection on stdio, so key generation
    # cannot write into the SSH stream. "-" keeps the listener if it fails.
    assert base64.b64decode(dropins[0]).decode() == (
        '[Socket]\nExecStartPre=-/usr/bin/ssh-keygen -A\n')


TMPFILES = 'type=11,value=io.systemd.credential.binary:tmpfiles.extra='
KEY_DIR = 'var/roothome/.ssh'


def test_armed_vsock_writes_the_key_under_var_roothome(tmp_path):
    """SELinux denied aurora's sshd the credential copy (run 53127828124, #876)."""
    out = armed_vsock_args(tmp_path)
    extras = [line[len(TMPFILES):] for line in out.splitlines() if line.startswith(TMPFILES)]
    assert len(extras) == 1
    snippet = base64.b64decode(extras[0]).decode()
    assert snippet.endswith('\n')
    lines = [line.split() for line in snippet.splitlines()]
    assert [line[:6] for line in lines] == [
        ['d', '/var/roothome', '0700', 'root', 'root', '-'],
        ['d', f'/{KEY_DIR}', '0700', 'root', 'root', '-'],
        ['f+~', f'/{KEY_DIR}/authorized_keys', '0600', 'root', 'root', '-'],
    ]
    # "~" makes tmpfiles decode the argument: the whole public key file.
    assert base64.b64decode(lines[2][6]) == (tmp_path / 'key.pub').read_bytes()

    tool = shutil.which('systemd-tmpfiles')
    if tool is None:
        pytest.skip('systemd-tmpfiles is not available')
    if os.geteuid() != 0:
        # Only root can chown to root; "-" leaves the owner alone.
        snippet = snippet.replace(' root root ', ' - - ')
    root = tmp_path / 'root'
    (root / 'var').mkdir(parents=True)
    subprocess.run([tool, '--create', f'--root={root}', '-'], input=snippet,
                   text=True, timeout=30, check=True)
    for path, mode in (('var/roothome', 0o700), (KEY_DIR, 0o700),
                       (f'{KEY_DIR}/authorized_keys', 0o600)):
        assert stat.S_IMODE((root / path).stat().st_mode) == mode
    assert (root / KEY_DIR / 'authorized_keys').read_bytes() == (
        tmp_path / 'key.pub').read_bytes()
