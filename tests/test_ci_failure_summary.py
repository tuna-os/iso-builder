"""#447: failed qualification jobs end with a short, legible failure summary."""
import json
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
