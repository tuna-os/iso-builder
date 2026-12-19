"""#447: failed qualification jobs end with a short, legible failure summary."""
import subprocess
import sys
from pathlib import Path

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
