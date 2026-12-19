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
