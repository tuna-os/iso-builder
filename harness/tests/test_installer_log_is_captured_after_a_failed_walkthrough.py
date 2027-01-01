"""A failed strict GUI install keeps the installer's own log.

Run 53077890771 (yellowfin-niri) failed on both legs with "Installation
failed". The page's log panel does not scroll past partitioning, and
install.log lives only in the live guest, so the artifact never held the
error. iso-e2e.sh now reads the log over the harness-owned UART after the
walkthrough has failed, and only then.
"""
import importlib.util
import socket
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('live_serial_diag', ROOT / 'scripts/live-serial-diag.py')
diag = importlib.util.module_from_spec(spec)
spec.loader.exec_module(diag)
SCRIPT = (ROOT / 'scripts/iso-e2e.sh').read_text()


def function(name):
    start = SCRIPT.index(f'\n{name}() {{\n') + 1
    return SCRIPT[start:SCRIPT.index('\n}\n', start) + 3]


def test_the_probe_reads_the_end_of_the_installer_log(tmp_path):
    (label, command), = diag.INSTALLER_LOG_PROBES
    log = tmp_path / '.var/app/org.tunaos.InstallerNiri/.local/state/tuna-installer/install.log'
    log.parent.mkdir(parents=True)
    log.write_text('[1/8] Partitioning disk\n' + 'x' * 100000 + '\nthe real error\n')
    got = subprocess.run(['bash', '-c', f'{{ {command} ; }} 2>&1 | head -c 60000'],
                         env={'HOME': str(tmp_path), 'PATH': '/usr/bin:/bin'},
                         capture_output=True, text=True).stdout
    assert label == 'installer-log'
    assert 'InstallerNiri' in got
    assert 'the real error' in got


def test_the_probe_reads_the_gnome_installer_debug_log(tmp_path):
    # Run 53098606219's guest journal: "Logging to /var/home/liveuser/.var/app/
    # org.bootcinstaller.Installer/cache/bootc-installer/installer-debug.log".
    (_, command), = diag.INSTALLER_LOG_PROBES
    log = tmp_path / '.var/app/org.bootcinstaller.Installer/cache/bootc-installer/installer-debug.log'
    log.parent.mkdir(parents=True)
    log.write_text('the real error\n')
    got = subprocess.run(['bash', '-c', f'{{ {command} ; }} 2>&1 | head -c 60000'],
                         env={'HOME': str(tmp_path), 'PATH': '/usr/bin:/bin'},
                         capture_output=True, text=True).stdout
    assert 'the real error' in got


def run_installer_log_mode(tmp_path, lost=0):
    """Run --installer-log against a fake getty and shell.

    The shell never sees the first `lost` characters typed after the login
    name, as if something else on the console had read them.
    """
    sock = tmp_path / 'c.sock'
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(str(sock))
    srv.listen(1)

    def getty():
        conn, _ = srv.accept()
        buf = b''
        logged_in, left = False, lost
        while data := conn.recv(4096):
            buf += data
            while b'\r' in buf:
                line, buf = buf.split(b'\r', 1)
                if logged_in and line:
                    line, left = line[left:], max(0, left - len(line))
                if line == b'liveuser':
                    logged_in = True
                elif line.startswith(b'echo BEGIN_'):
                    name = line.split(b'echo ')[1].split(b';')[0].replace(b"''", b'')[6:]
                    conn.sendall(b'BEGIN_' + name + b'\r\nthe real error\r\nEND_' + name + b'\r\n')
                elif line == b'echo $((6000+7))':
                    conn.sendall(line + b'\r\n6007\r\n')
                elif not logged_in:
                    conn.sendall(b'host login: ')
                elif line:
                    conn.sendall(b'-bash: syntax error\r\n')

    threading.Thread(target=getty, daemon=True).start()
    out = tmp_path / 'installer-log.txt'
    argv = sys.argv
    sys.argv = ['x', '--console', str(sock), '--out', str(out), '--installer-log']
    try:
        assert diag.main() == 0
    finally:
        sys.argv = argv
    return out.read_text()


def test_installer_log_mode_logs_in_and_writes_only_that_probe(tmp_path):
    text = run_installer_log_mode(tmp_path)
    assert '===== installer-log =====\nthe real error' in text
    assert text.count('=====') == 2


def test_input_lost_after_login_does_not_cost_the_log(tmp_path):
    # Run 53090691906: the first 62 characters of the probe command never
    # reached bash, on both legs, and both captures read "(timed out)".
    text = run_installer_log_mode(tmp_path, lost=62)
    assert '===== installer-log =====\nthe real error' in text


def run_capture(tmp_path, python_rc=0):
    calls = tmp_path / 'calls'
    script = function('strict_capture_installer_log') + f'''
timeout() {{ shift; "$@"; }}
python3() {{ echo "$@" >>{calls}; return {python_rc}; }}
SCRIPT_DIR=/s OUTPUT_DIR={tmp_path} CANDIDATE_CONSOLE=/c.sock
strict_capture_installer_log luks
echo "rc=$?"
'''
    r = subprocess.run(['bash', '-euo', 'pipefail', '-c', script], capture_output=True, text=True)
    return r, calls.read_text()


def test_capture_writes_into_the_diagnostics_directory(tmp_path):
    r, calls = run_capture(tmp_path)
    assert 'rc=0' in r.stdout, r.stderr
    assert f'--console /c.sock --out {tmp_path}/installer-log-luks.txt --installer-log' in calls


def test_a_capture_that_fails_does_not_change_the_verdict(tmp_path):
    r, _ = run_capture(tmp_path, python_rc=1)
    assert 'rc=0' in r.stdout, r.stderr


def test_only_a_failed_walkthrough_reads_the_guest():
    body = function('run_strict_gui_install')
    assert SCRIPT.count('strict_capture_installer_log "$mode"') == 1
    failed = body.index('strict GUI walkthrough (${mode}) failed')
    call = body.index('strict_capture_installer_log "$mode"')
    assert failed < call < body.index('\n\t\t\tfi\n', failed)
    assert call < body.index('poweroff_and_wait_vm')
