"""The vsock fallback gives a keyless guest sshd its host keys (#822).

In run 52806477808 every vsock login to the live Dakota system ended with
`sshd: no hostkeys available -- exiting.`: the sockets that systemd-ssh-generator
makes start `sshd -i`, and nothing on that image had generated a host key.
"""
import base64
import subprocess
from pathlib import Path

from test_guest_journal_forward import function

PREFIX = 'type=11,value=io.systemd.credential.binary:systemd.unit-dropin.sshd-vsock.socket='


def test_armed_vsock_generates_host_keys_before_the_socket_listens(tmp_path):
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
    out = subprocess.run(['bash', '-euo', 'pipefail', '-c', f'''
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
    dropins = [line[len(PREFIX):] for line in out.splitlines() if line.startswith(PREFIX)]
    assert len(dropins) == 1
    # A socket's ExecStartPre has no connection on stdio, so key generation
    # cannot write into the SSH stream. "-" keeps the listener if it fails.
    assert base64.b64decode(dropins[0]).decode() == (
        '[Socket]\nExecStartPre=-/usr/bin/ssh-keygen -A\n')
