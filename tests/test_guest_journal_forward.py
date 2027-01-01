"""The harness keeps the guest journal, so a failed SSH login has a guest-side reason (#822).

In run 52789406680 the guest's vsock sshd closed the connection before its
banner. Why is in the guest journal only, which never reaches the serial log of
a browser-built ISO.
"""
import re
import subprocess
from pathlib import Path

HARNESS = (Path(__file__).resolve().parents[1] / 'harness/scripts/iso-e2e.sh').read_text()


def function(name):
    found = re.search(rf'^{name}\(\) \{{\n.*?^\}}\n', HARNESS, re.M | re.S)
    assert found, f'{name} is not defined in iso-e2e.sh'
    return found.group(0)


def bash(script):
    return subprocess.run(['bash', '-euo', 'pipefail', '-c', script], text=True,
                          capture_output=True, timeout=30, check=True)


def test_armed_vsock_forwards_the_guest_journal_to_a_host_file(tmp_path):
    bins = tmp_path / 'bin'
    bins.mkdir()
    # socat stands in for both the capability probe and the listener.
    (bins / 'socat').write_text(
        '#!/bin/sh\n'
        '[ "$1" = -V ] && { echo "#define WITH_VSOCK 1"; exit 0; }\n'
        f'echo "$@" >"{tmp_path}/listener-args"\n'
        'echo MESSAGE=from-the-guest\n')
    (bins / 'ssh-keygen').write_text(
        '#!/bin/sh\nwhile [ "$1" != -f ]; do shift; done\necho key >"$2"; echo pub >"$2.pub"\n')
    for stub in bins.iterdir():
        stub.chmod(0o755)
    device = tmp_path / 'vhost-vsock'
    device.touch()
    setup = function('setup_vsock').replace('/dev/vhost-vsock', str(device))
    out = bash(f'''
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
''').stdout
    assert 'type=11,value=io.systemd.credential:journal.forward_to_socket=vsock:2:3222' in out.splitlines()
    assert 'VSOCK-LISTEN:3222,fork' in (tmp_path / 'listener-args').read_text()
    assert (tmp_path / 'guest-journal.export').read_text() == 'MESSAGE=from-the-guest\n'


def test_ssh_failure_prints_only_the_guest_sshd_messages(tmp_path):
    journal = tmp_path / 'guest-journal.export'
    journal.write_text(
        'SYSLOG_IDENTIFIER=sshd\nMESSAGE=sshd: no hostkeys available -- exiting.\n\n'
        'SYSLOG_IDENTIFIER=gdm\nMESSAGE=unrelated\n\n'
        'UNIT=sshd-vsock@1.service\nMESSAGE=sshd-vsock@1.service: Failed with result\n\n')
    err = '\n'.join(sshd_evidence(journal))
    assert 'no hostkeys available' in err
    assert 'Failed with result' in err
    assert 'unrelated' not in err


def test_ssh_failure_without_a_journal_does_not_abort(tmp_path):
    sshd_evidence(tmp_path / 'absent')


def sshd_evidence(journal):
    return bash(f'GUEST_JOURNAL="{journal}"\n{function("print_sshd_evidence")}\n'
                f'{function("echo_guest_sshd_journal")}echo_guest_sshd_journal\n').stderr.splitlines()


def test_ssh_failure_marks_sshd_and_credential_messages_as_evidence(tmp_path):
    journal = tmp_path / 'guest-journal.export'
    journal.write_text(
        'SYSLOG_IDENTIFIER=systemd\nMESSAGE=Failed to load credential ssh.ephemeral-authorized_keys-all\n\n'
        'SYSLOG_IDENTIFIER=audit\nMESSAGE=avc:  denied  { read } for comm="sshd-session"\n\n'
        'SYSLOG_IDENTIFIER=gdm\nMESSAGE=unrelated\n\n'
        # One record per login attempt must not push the boot messages out.
        + ''.join(f'SYSLOG_IDENTIFIER=sshd-session\nMESSAGE=Connection closed by root port {n}\n\n'
                  for n in range(40)))
    assert sshd_evidence(journal)[1:] == [
        'sshd-evidence: journal: Failed to load credential ssh.ephemeral-authorized_keys-all',
        'sshd-evidence: journal: avc:  denied  { read } for comm="sshd-session"',
        'sshd-evidence: journal: Connection closed by root port 0']


def test_ssh_failure_marks_serial_sshd_and_credential_lines(tmp_path):
    serial = tmp_path / 'serial.log'
    serial.write_text('Failed to import credential ssh.authorized_keys.root\r\nunrelated\r\n'
                      'Started sshd-vsock@1.service\r\nStarted sshd-vsock@2.service\r\n')
    assert serial_evidence(serial) == [
        'sshd-evidence: serial: Failed to import credential ssh.authorized_keys.root',
        'sshd-evidence: serial: Started sshd-vsock@1.service']


def syscall(n):
    # Audit SYSCALL arguments are hex addresses that change with each process.
    return (f'SYSCALL arch=c000003e syscall=257 success=no exit=-13 a0=ffffff9c a1={0x76b0d8f16adf + n * 0x9e3779b:x} '
            f'a2=0x{0xbeef + n * 4099:x} pid={900 + n} comm="sshd-session"')


FAILED_CREDENTIAL = 'Failed to load credential ssh.ephemeral-authorized_keys-all'
DENIAL = 'avc:  denied  { read } for comm="sshd-session"'


def serial_evidence(serial):
    return bash(f'SERIAL_LOG="{serial}"\n{function("print_sshd_evidence")}\n'
                f'{function("echo_guest_sshd_serial")}echo_guest_sshd_serial\n').stderr.splitlines()[1:]


def test_ssh_failure_journal_keeps_causes_through_many_audit_records(tmp_path):
    journal = tmp_path / 'guest-journal.export'
    messages = [FAILED_CREDENTIAL]
    for n in range(31):
        messages += [DENIAL, syscall(n), f'Connection closed by root port {n}']
    journal.write_text(''.join(f'SYSLOG_IDENTIFIER=audit\nMESSAGE={m}\n\n' if 'Connection' not in m
                               else f'SYSLOG_IDENTIFIER=sshd-session\nMESSAGE={m}\n\n' for m in messages))
    assert sshd_evidence(journal)[1:] == [
        f'sshd-evidence: journal: {m}' for m in
        (FAILED_CREDENTIAL, DENIAL, syscall(0), 'Connection closed by root port 0')]


def test_ssh_failure_serial_keeps_causes_through_many_audit_records(tmp_path):
    serial = tmp_path / 'serial.log'
    lines = [FAILED_CREDENTIAL]
    for n in range(31):
        lines += [f'audit: type=1400 {DENIAL}', f'audit: type=1300 {syscall(n)}']
    serial.write_text(''.join(f'{x}\n' for x in lines))
    assert serial_evidence(serial) == [f'sshd-evidence: serial: {x}' for x in lines[:3]]


def test_ssh_failure_keeps_the_first_and_last_distinct_messages(tmp_path):
    words = [f'reason-{chr(97 + n // 26)}{chr(97 + n % 26)}' for n in range(60)]
    journal = tmp_path / 'guest-journal.export'
    journal.write_text(''.join(f'SYSLOG_IDENTIFIER=sshd\nMESSAGE={w}\n\n' for w in words))
    serial = tmp_path / 'serial.log'
    serial.write_text(''.join(f'sshd: {w}\n' for w in words))
    for out in (sshd_evidence(journal)[1:], serial_evidence(serial)):
        assert len(out) == 30
        assert out[0].endswith('reason-aa') and out[-1].endswith(words[-1])


# Each can be the only trace of why the key was refused.
KEY_MESSAGES = (
    'Failed to create directory or subvolume "/root/.ssh": Permission denied',
    'avc:  denied  { write } for comm="systemd-tmpfile" tcontext=system_u:object_r:ssh_home_t:s0',
    'Failed to create directory or subvolume "/var/roothome": Read-only file system',
    'SSH: could not store the credential',
    'Failed to import credentials: Bad message',
    'Failed to decode SMBIOS credential, ignoring.',
    'Unable to generate host keys',
)


def test_ssh_failure_shows_every_kind_of_key_message(tmp_path):
    journal = tmp_path / 'guest-journal.export'
    journal.write_text(''.join(f'SYSLOG_IDENTIFIER=systemd-tmpfiles\nMESSAGE={m}\n\n' for m in KEY_MESSAGES)
                       + '_SYSTEMD_UNIT=ssh.service\nMESSAGE=Server listening\n\n')
    assert sshd_evidence(journal)[1:] == [
        f'sshd-evidence: journal: {m}' for m in (*KEY_MESSAGES, 'Server listening')]
    serial = tmp_path / 'serial.log'
    serial.write_text(''.join(f'{m}\n' for m in KEY_MESSAGES))
    assert serial_evidence(serial) == [f'sshd-evidence: serial: {m}' for m in KEY_MESSAGES]
