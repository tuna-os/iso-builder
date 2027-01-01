"""#447: failed qualification jobs end with a short, legible failure summary."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parents[1] / 'scripts/ci-failure-summary.py'


def run(tmp, results, env_extra=None):
    out = tmp / 'out' / 'summary.txt'
    env = {'RUNNER_TEMP': str(tmp / 'temp'), 'PATH': '/usr/bin:/bin'}
    env.update(env_extra or {})
    r = subprocess.run([sys.executable, '-I', str(SCRIPT), '--slug', 'cell', '--out', str(out),
                        '--results', str(results), '--step', 'checkout=success',
                        '--step', 'browser-build=failure'],
                       env=env, capture_output=True, text=True)
    return r, out


def test_summary_names_step_exit_code_error_iso_and_disk(tmp_path):
    res = tmp_path / 'test-results' / 'case'
    res.mkdir(parents=True)
    (res / 'error-context.md').write_text('Error: page.goto timed out\n' + 'x' * 500 + '\n')
    d = tmp_path / 'temp' / 'browser-samples-cell-1'
    d.mkdir(parents=True)
    (d / 'build-attempt-cell-s1.json').write_text('{"sample":1,"exitCode":1}')
    (tmp_path / 'temp' / 'cell.iso').write_bytes(b'0' * 1024)
    summ = tmp_path / 'gh-summary.md'
    r, out = run(tmp_path, tmp_path / 'test-results', {'GITHUB_STEP_SUMMARY': str(summ)})
    assert r.returncode == 0
    text = out.read_text()
    assert 'failed step: browser-build' in text
    assert 's1=1' in text
    assert 'page.goto timed out' in text
    assert 'cell.iso' in text and 'free: /' in text
    lines = text.splitlines()
    assert len(lines) <= 12 and all(len(x) <= 200 for x in lines)
    assert 'page.goto timed out' in summ.read_text()


def test_missing_directories_still_exit_zero(tmp_path):
    r, out = run(tmp_path, tmp_path / 'nope')
    assert r.returncode == 0
    assert 'no build-attempt file' in out.read_text()


def test_unwritable_out_still_exits_zero(tmp_path):
    r = subprocess.run([sys.executable, '-I', str(SCRIPT), '--slug', 'c', '--out', '/proc/nope/x'],
                       capture_output=True, text=True)
    assert r.returncode == 0


def test_roundtrip_iso_and_failed_build_evidence(tmp_path):
    res = tmp_path / 'test-results'
    res.mkdir()
    (res / 'failed-build-qual-evidence-cell-s1.json').write_text('{"error":{"message":"boom in build"}}')
    (tmp_path / 'temp').mkdir()
    (tmp_path / 'temp' / 'cell-roundtrip.iso').write_bytes(b'0' * 1024)
    r, out = run(tmp_path, res)
    assert r.returncode == 0
    text = out.read_text()
    assert 'boom in build' in text and 'cell-roundtrip.iso' in text


# The message that describe() in e2e/tests/builder.spec.js builds.
BUILD_ERROR = '\n'.join([
    'build never completed for marlin:kde-nvidia',
    '  last stage: Build failed.  (wasm=812 MB)',
    '  engine died: [browser:log] !!! tbox failed: example engine reason',
    '  log tail:',
    *(f'log line {n} ' + 'y' * 80 for n in range(40)),
    '',
    'engine died during build: example underlying error',
    '',
])


def error_context(message=None):
    """The file as Playwright's lib/errorContext.js writes it."""
    details = ['', '# Error details', '', '```', f'Error: {message}', '```', '',
               '```yaml', '- text: aria snapshot of the error', '```'] if message else []
    return '\n'.join([
        '# Instructions', '', '- Following Playwright test failed.',
        '- Explain why, be concise, respect Playwright best practices.',
        '- Provide a snippet of code with the fix, if possible.', '',
        '# Test info', '', '- Name: builder.spec.js >> iso builder >> full build @full',
        '- Location: tests/builder.spec.js:430:3', *details, '',
        '# Page snapshot', '', '```yaml', '- heading "TunaOS ISO Builder"', '```', '',
        '# Test source', '', '```ts', '  609 | # not a heading', '```'])


def errors(out):
    lines = out.read_text().splitlines()
    assert len(lines) <= 12 and all(len(x) <= 200 for x in lines)
    return lines[lines.index('errors:') + 1:]


def test_error_context_shows_the_error_not_the_preamble(tmp_path):
    res = tmp_path / 'test-results' / 'case'
    res.mkdir(parents=True)
    (res / 'error-context.md').write_text(error_context(BUILD_ERROR))
    r, out = run(tmp_path, tmp_path / 'test-results')
    assert r.returncode == 0
    errs = errors(out)
    assert errs[:3] == [
        'Error: build never completed for marlin:kde-nvidia',
        'last stage: Build failed. (wasm=812 MB)',
        'engine died: [browser:log] !!! tbox failed: example engine reason']
    assert errs[-1] == 'engine died during build: example underlying error'
    text = '\n'.join(errs)
    for noise in ('Instructions', 'Test info', 'Name:', '```', 'snapshot', 'heading'):
        assert noise not in text


def test_error_context_without_details_skips_the_boilerplate(tmp_path):
    res = tmp_path / 'test-results'
    res.mkdir()
    (res / 'error-context.md').write_text(error_context())
    r, out = run(tmp_path, res)
    assert r.returncode == 0
    errs = errors(out)
    assert errs[0] == '# Page snapshot'
    assert '- heading "TunaOS ISO Builder"' in errs


def test_evidence_error_comes_first_and_both_sources_show(tmp_path):
    res = tmp_path / 'test-results'
    (res / 'case').mkdir(parents=True)
    (res / 'case' / 'error-context.md').write_text(error_context('context head\n' + 'filler\n' * 30 + 'context end'))
    name = 'failed-build-qual-evidence-cell-s1.json'
    (res / name).write_text(json.dumps({'error': {'name': 'Error', 'message': BUILD_ERROR}}))
    r, out = run(tmp_path, res)
    assert r.returncode == 0
    errs = errors(out)
    assert errs[:4] == [
        f'{name}: build never completed for marlin:kde-nvidia',
        'last stage: Build failed. (wasm=812 MB)',
        'engine died: [browser:log] !!! tbox failed: example engine reason',
        'engine died during build: example underlying error']
    assert errs[4] == 'Error: context head' and errs[-1] == 'context end'


def guest_log(tmp, text):
    (tmp / 'temp').mkdir()
    (tmp / 'temp' / 'guest-verify-cell.log').write_text(text)


def test_guest_log_error_lines_are_shown_without_workflow_commands(tmp_path):
    guest_log(tmp_path, '\n'.join([
        '==> Booting the ISO', 'ERROR: readiness marker not seen within 900s', 'noise ' * 100,
        '::error title=Guest: blank::the screen stayed black', '  ::error::indented',
        '::warning::ERROR: from a warning', 'last line', '']))
    r, out = run(tmp_path, tmp_path / 'nope')
    assert r.returncode == 0
    assert errors(out) == ['ERROR: readiness marker not seen within 900s', 'the screen stayed black',
                           'indented', 'ERROR: from a warning']


def test_guest_log_without_an_error_shows_its_last_lines(tmp_path):
    guest_log(tmp_path, '\n'.join([*(f'line {n} ' + 'z' * 300 for n in range(40)), '', '::warning::the end', '', '']))
    r, out = run(tmp_path, tmp_path / 'nope')
    assert r.returncode == 0
    errs = errors(out)
    assert [e.split()[1] for e in errs[:-1]] == [str(n) for n in range(40 - len(errs) + 1, 40)]
    assert len(errs) > 1 and errs[-1] == 'the end'


def test_many_guest_errors_keep_the_limits_and_the_last_one(tmp_path):
    guest_log(tmp_path, '\n'.join(f'ERROR: number {n} ' + 'z' * 300 for n in range(40)))
    r, out = run(tmp_path, tmp_path / 'nope')
    assert r.returncode == 0
    errs = errors(out)
    assert errs[0].startswith('ERROR: number 0 ') and errs[-1].startswith('ERROR: number 39 ')


def test_without_a_guest_log_the_output_is_unchanged(tmp_path):
    (tmp_path / 'temp').mkdir()
    (tmp_path / 'temp' / 'guest-verify-other.log').write_text('ERROR: another cell\n')
    r, out = run(tmp_path, tmp_path / 'nope')
    assert r.returncode == 0
    assert out.read_text().splitlines()[-1] == f'errors: none found under {tmp_path / "nope"}'


SYSROOT_FAILED = ('[\x1b[0;1;31mFAILED\x1b[0m] Failed to mount '
                  '\x1b[0;1;39msysroot.mount\x1b[0m - /sysroot.\r')
NOT_READY = 'ERROR: readiness marker not seen within 900s'


def run_serial(tmp, serial, guest=NOT_READY, outcome='failure', extra=(), step='verify-guest'):
    """Run in tmp, with the serial log at the harness's default output path."""
    if guest is not None:
        guest_log(tmp, guest + '\n')
    if serial is not None:
        (tmp / 'luks-verify-cell').mkdir()
        (tmp / 'luks-verify-cell' / 'serial.log').write_bytes(serial.encode())
    out = tmp / 'summary.txt'
    r = subprocess.run([sys.executable, '-I', str(SCRIPT), '--slug', 'cell', '--out', str(out),
                        '--results', 'nope', '--step', 'browser-build=success',
                        '--step', f'{step}={outcome}', *extra], cwd=tmp,
                       env={'RUNNER_TEMP': str(tmp / 'temp'), 'PATH': '/usr/bin:/bin'},
                       capture_output=True, text=True)
    assert r.returncode == 0 and r.stderr == ''
    return out


def test_serial_boot_failure_is_shown_without_ansi_after_the_harness_error(tmp_path):
    out = run_serial(tmp_path, '\n'.join([
        '[    1.0] loop: module loaded\r', SYSROOT_FAILED, SYSROOT_FAILED,
        '[\x1b[0;1;38:5:185mDEPEND\x1b[0m] Dependency failed for OSTree Prepare OS/.\r',
        '\x1b]3008;start=abc\x1b\\Entering emergency mode. Exit the shell to continue.\r', '[  OK  ] Reached target\r']))
    assert errors(out) == [
        NOT_READY,
        'serial: [FAILED] Failed to mount sysroot.mount - /sysroot.',
        'serial: [DEPEND] Dependency failed for OSTree Prepare OS/.',
        'serial: Entering emergency mode. Exit the shell to continue.']


def test_serial_causes_survive_many_systemd_failures(tmp_path):
    fatal = 'Tacklebox: FATAL: cannot loop-mount /LiveOS/squashfs.img'
    overlay = "[12.5] overlayfs: failed to resolve '/run/lower': -2"
    out = run_serial(tmp_path, '\n'.join([
        *(f'[FAILED] Failed to start early{n}.service.' for n in range(20)), fatal,
        *(f'[FAILED] Failed to mount overlay{n}.mount.' for n in range(20)), overlay,
        overlay.replace('12.5', '13.5'),
        *(f'[DEPEND] Dependency failed for late{n}.' for n in range(20))]))
    errs = errors(out)
    assert errs[:3] == [NOT_READY, f'serial: {fatal}', f'serial: {overlay}']
    assert errs[3] == 'serial: [FAILED] Failed to start early0.service.' and len(errs) == 7


def test_serial_selects_each_kind_of_cause(tmp_path):
    lines = ['Tacklebox: live device /dev/sr0 did not appear within 60s',
             '>>> Tacklebox: ERROR: failed to rebase /sysroot',
             'mount[412]: mount: /sysroot: wrong fs type, bad option, bad superblock on overlay.',
             '[9.1] erofs (device loop0): cannot find valid erofs superblock',
             '[9.2] I/O error, dev sr0, sector 64 op 0x0:(READ)',
             '[9.9] Kernel panic - not syncing: Attempted to kill init!']
    noise = ['>>> Tacklebox: live root prepared (sysroot.mount assembles the overlay)',
             'mount: /run/live: WARNING: source write-protected, mounted read-only.',
             '[    9.3] I/O error, dev sr0, sector 72 op 0x0:(READ)']
    out = run_serial(tmp_path, '\n'.join([noise[0], *lines[:5], *noise[1:], lines[5]]))
    assert errors(out) == [NOT_READY, *(f'serial: {x}' for x in lines)]


def test_serial_without_a_match_shows_its_tail(tmp_path):
    out = run_serial(tmp_path, '\r\n'.join([*(f'boot line {n}' for n in range(30)), '', '\x1b[0m', '']))
    assert errors(out) == [NOT_READY, *(f'serial: boot line {n}' for n in range(24, 30))]


def test_empty_serial_log_is_named(tmp_path):
    assert errors(run_serial(tmp_path, '')) == [NOT_READY, 'serial: log is empty']


def test_missing_or_unreadable_serial_log_leaves_the_output_unchanged(tmp_path):
    assert errors(run_serial(tmp_path, None)) == [NOT_READY]
    (tmp_path / 'luks-verify-cell' / 'serial.log').mkdir(parents=True)
    assert errors(run_serial(tmp_path, None, guest=None)) == [NOT_READY]


def test_serial_is_read_only_when_the_guest_step_failed(tmp_path):
    assert errors(run_serial(tmp_path, SYSROOT_FAILED, outcome='skipped')) == [NOT_READY]


def test_strict_guest_failure_does_not_read_the_rotated_serial_log(tmp_path):
    # The strict harness moves each boot's console to strict-<mode>-*-serial.log
    # and truncates serial.log; a diagnostic run writes to luks-verify-<slug>-diag.
    diag = tmp_path / 'luks-verify-cell-diag'
    diag.mkdir()
    (diag / 'serial.log').write_text('Kernel panic - not syncing\n')
    out = run_serial(tmp_path, '', step='strict-guest')
    assert errors(out) == [NOT_READY]
    (tmp_path / 'luks-verify-cell' / 'serial.log').write_text('Kernel panic - stale leg\n')
    assert errors(run_serial(tmp_path, None, guest=None, step='strict-guest')) == [NOT_READY]


def test_installed_boot_failure_reads_the_installed_serial_log(tmp_path):
    # After the install, --luks truncates serial.log and the encrypted boot's
    # console goes to installed-serial.log.
    unlock = 'ERROR: encrypted disk did not unlock with the passphrase / reach login'
    run_serial(tmp_path, '', guest=unlock)
    (tmp_path / 'luks-verify-cell' / 'live-serial.log').write_text('Kernel panic - live boot\n')
    installed = tmp_path / 'luks-verify-cell' / 'installed-serial.log'
    installed.write_text(SYSROOT_FAILED + '\n')
    assert errors(run_serial(tmp_path, None, guest=None)) == [
        unlock, 'serial: [FAILED] Failed to mount sysroot.mount - /sysroot.']
    installed.write_text('')
    assert errors(run_serial(tmp_path, None, guest=None)) == [unlock, 'serial: log is empty']


def test_live_serial_log_wins_while_it_has_content(tmp_path):
    run_serial(tmp_path, SYSROOT_FAILED)
    (tmp_path / 'luks-verify-cell' / 'installed-serial.log').write_text('Kernel panic - other boot\n')
    assert errors(run_serial(tmp_path, None, guest=None)) == [
        NOT_READY, 'serial: [FAILED] Failed to mount sysroot.mount - /sysroot.']


def test_serial_argument_overrides_the_default_path(tmp_path):
    other = tmp_path / 'other.log'
    other.write_text('Kernel panic - not syncing\n')
    out = run_serial(tmp_path, SYSROOT_FAILED, extra=('--serial', str(other)))
    assert errors(out) == [NOT_READY, 'serial: Kernel panic - not syncing']


def test_serial_keeps_the_line_and_width_limits(tmp_path):
    out = run_serial(tmp_path, '\n'.join(f'Tacklebox: FATAL: number {n} ' + 'z' * 300 for n in range(40)),
                     guest='\n'.join(f'ERROR: harness {n}' for n in range(40)))
    errs = errors(out)
    assert len(out.read_text().splitlines()) == 12
    assert errs[0] == 'ERROR: harness 0'
    serial = [e for e in errs if e.startswith('serial: ')]
    assert len(serial) == 3 and all(len(e) == 200 for e in serial)
    assert 'number 0 ' in serial[0] and 'number 39 ' in serial[-1]


def test_serial_line_cannot_act_as_a_workflow_command(tmp_path):
    out = run_serial(tmp_path, '::add-mask::Kernel panic\n##[error]Kernel panic two\n')
    for line in out.read_text().splitlines():
        assert not line.lstrip().startswith('::') and '##[' not in line
    assert 'serial: ::add-mask::Kernel panic' in errors(out)


def _job(text, name):
    start = text.index(f'\n  {name}:\n')
    nxt = text.find('\n  worker-test:', start) if name == 'full-matrix' else text.find('\n  full-matrix:', start)
    return text[start:nxt]


def test_workflow_wires_summary_around_cleanup():
    import re
    wf = (Path(__file__).parents[1] / '.github/workflows/ci.yml').read_text()
    for job in ('full-gpu-build', 'full-matrix'):
        body = _job(wf, job)
        a = body.index('name: summarize failure (before cleanup)')
        c = body.index('name: cleanup')
        z = body.index('name: report failure summary')
        assert a < c < z
        assert 'if: failure()' in body[a:c] and 'if: failure()' in body[z:]
        assert 'python3 -I scripts/ci-failure-summary.py' in body[a:c]
        assert '--step browser-build=' in body[a:c]
        assert '::error' in body[z:]
    fm = _job(wf, 'full-matrix')
    seg = fm[fm.index('name: summarize failure (before cleanup)'):fm.index('name: cleanup')]
    for step in ('hosted-disk-check', 'iso-roundtrip', 'strict-guest', 'verify-guest'):
        assert f'--step {step}=' in seg
        assert re.search(rf'\n        id: {step}\n', fm)


def test_ssh_failure_summary_shows_the_sshd_evidence(tmp_path):
    check = 'ERROR: SSH check failed: vsock: root@e2e-vsock: Permission denied (publickey).'
    cause = 'sshd-evidence: journal: Could not open authorized keys: Permission denied'
    out = run_serial(tmp_path, '[FAILED] Failed to start bootloader-update.service.\n', guest='\n'.join([
        *[check] * 31, 'ERROR: SSH not available',
        'sshd-evidence: serial: Started sshd-vsock@1.service',
        'sshd-evidence: serial: Started sshd-vsock@2.service',
        *(f'sshd-evidence: journal: Connection closed by root port {n} [preauth]' for n in range(20)),
        cause, 'sshd-evidence: journal: ##[error]ERROR: hostile']))
    errs = errors(out)
    assert errs[:2] == [check, 'ERROR: SSH not available']
    assert cause in errs
    assert 'serial: [FAILED] Failed to start bootloader-update.service.' in errs
    assert sum('Connection closed' in e for e in errs) <= 1
    assert sum('sshd-vsock@' in e for e in errs) <= 1
    assert not any('##[' in e for e in errs)
    assert len(out.read_text().splitlines()) <= 12


def test_ssh_failure_summary_counts_audit_records_with_hex_arguments_once(tmp_path):
    cause = 'sshd-evidence: journal: Failed to load credential ssh.authorized_keys.root'
    out = run_serial(tmp_path, 'booted\n', guest='\n'.join([
        'ERROR: SSH not available',
        *(f'sshd-evidence: journal: SYSCALL exit=-13 a0=ffffff9c a1={0x76b0d8f16adf + n * 0x9e3779b:x} '
          f'a2=0x{0xbeef + n * 4099:x} comm="sshd-session"' for n in range(30)),
        cause]))
    errs = errors(out)
    assert cause in errs
    assert sum('SYSCALL' in e for e in errs) == 1


def test_ssh_failure_summary_puts_failures_before_mere_mentions(tmp_path):
    failures = ['sshd-evidence: journal: Unable to generate host keys',
                'sshd-evidence: journal: avc: denied { read } for comm="sshd-session"']
    out = run_serial(tmp_path, 'booted\n', guest='\n'.join([
        'ERROR: SSH not available',
        *(f'sshd-evidence: journal: Received credential ssh.authorized_keys.{chr(97 + n)}' for n in range(20)),
        *failures]))
    assert [e for e in errors(out) if e.startswith('sshd-evidence: ')][:2] == failures


# The order the harness prints in: serial evidence, then journal evidence.
ROUTINE_SSHD_LINES = (
    'sshd-evidence: serial: [  OK  ] Listening on sshd-vsock.socket - OpenSSH Server Socket.',
    'sshd-evidence: serial: [  OK  ] Finished sshd-keygen@rsa.service - OpenSSH rsa Server Key Generation.',
    'sshd-evidence: serial:          Starting sshd.service - OpenSSH server daemon...',
    'sshd-evidence: serial: [   12.345678] systemd[1]: Started sshd-vsock@1.service.',
    'sshd-evidence: journal: Finished sshd-keygen@ed25519.service - OpenSSH ed25519 Server Key Generation.',
    'sshd-evidence: journal: Reached target sshd-keygen.target.',
    'sshd-evidence: journal: Closed sshd-unix-local.socket - OpenSSH Server Socket.',
    'sshd-evidence: journal: Server listening on 0.0.0.0 port 22.',
)


def ssh_refusal_errors(tmp_path, *lines):
    # As in #876: two harness errors and a failed unit leave little room.
    out = run_serial(tmp_path, '[FAILED] Failed to start bootloader-update.service.\n', guest='\n'.join([
        'ERROR: SSH check failed: Permission denied (publickey).', 'ERROR: SSH not available', *lines]))
    return errors(out)


@pytest.mark.parametrize('reason', [
    'User root not allowed because account is locked',
    'User root from UNKNOWN not allowed because not listed in AllowUsers',
    'userauth_pubkey: signature algorithm ssh-ed25519 not in PubkeyAcceptedAlgorithms [preauth]',
    'error: maximum authentication attempts exceeded for root from UNKNOWN port 65535 ssh2 [preauth]',
    'Disconnecting authenticating user root UNKNOWN: Too many authentication failures [preauth]',
    'ROOT LOGIN REFUSED FROM UNKNOWN',
    'Root login is not permitted',
    'Invalid user root from UNKNOWN port 65535',
    'Certificate invalid: expired',
    'Account root has expired',
    'fatal: monitor_read: unpermitted request',
    'AuthorizedKeysFile /root/.ssh/authorized_keys: No such file or directory',
    'Bad owner or permissions on /var/roothome',
    'Unsupported key: cannot verify',
])
def test_ssh_failure_summary_shows_why_sshd_refused_the_key(tmp_path, reason):
    line = f'sshd-evidence: journal: {reason}'
    assert line in ssh_refusal_errors(tmp_path, *ROUTINE_SSHD_LINES, line)


def test_ssh_failure_summary_puts_routine_unit_lines_last(tmp_path):
    # A wording no pattern knows must still come before the boot chatter.
    said = 'sshd-evidence: journal: Connection closed by authenticating user root [preauth]'
    errs = ssh_refusal_errors(tmp_path, *ROUTINE_SSHD_LINES, said)
    assert [e for e in errs if e.startswith('sshd-evidence: ')][0] == said


def test_ssh_failure_summary_puts_journal_before_serial_in_a_group(tmp_path):
    serial, journal = (f'sshd-evidence: {s}: error: {s} reason' for s in ('serial', 'journal'))
    errs = ssh_refusal_errors(tmp_path, serial, journal)
    assert [e for e in errs if e.startswith('sshd-evidence: ')] == [journal, serial]
