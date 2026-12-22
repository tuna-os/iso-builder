"""#126: every full-matrix sweep ends in one dated, complete and honest result table."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
import yaml

ROOT = Path(__file__).parents[1]
SCRIPT = ROOT / 'scripts/full-matrix-report.py'
sys.path.insert(0, str(ROOT / 'tests'))
from ci_sources import recipe  # noqa: E402

WORKFLOW = yaml.safe_load((ROOT / '.github/workflows/ci.yml').read_text())
JOB = WORKFLOW['jobs']['full-matrix']
STEPS = JOB['steps']
SHA = 'a' * 40


def run(*args):
    return subprocess.run([sys.executable, '-I', str(SCRIPT), *map(str, args)], text=True, capture_output=True)


def write_cell(tmp, slug, *, qualify=True, build='success', guest='success', job='success', attempt=1,
               walkthrough=None):
    harness = tmp / 'work' / f'luks-verify-{slug}'
    if walkthrough is not None:
        (harness / 'walkthrough').mkdir(parents=True, exist_ok=True)
        (harness / 'walkthrough/walkthrough-de.json').write_text(
            walkthrough if isinstance(walkthrough, str) else json.dumps(walkthrough))
    out = tmp / 'cells' / f'cell-result-{slug}-a{attempt}' / f'cell-result-{slug}.json'
    r = run('cell', '--slug', slug, '--ref', slug.replace('-', ':'), '--base', 'Base', '--qualify', str(qualify).lower(),
            '--browser-build', build, '--verify-guest', guest, '--job-status', job, '--harness-output', harness,
            '--run-id', '77', '--attempt', attempt, '--sha', SHA, '--out', out)
    assert r.returncode == 0, r.stderr
    return json.loads(out.read_text())


def report(tmp, *planned):
    """Run `report` for (slug, qualify) pairs; return the Markdown, its rows by edition, and the merged JSON."""
    plan = tmp / 'plan.json'
    plan.write_text(json.dumps([{'slug': s, 'ref': s.replace('-', ':'), 'base': 'Base', 'qualify': q}
                                for s, q in planned]))
    r = run('report', '--plan', plan, '--cells', tmp / 'cells', '--run-id', '77', '--sha', SHA,
            '--markdown', tmp / 'out/report.md', '--json', tmp / 'out/report.json')
    assert r.returncode == 0, r.stderr
    text = (tmp / 'out/report.md').read_text()
    rows = {}
    for line in text.splitlines():
        if line.startswith('| `'):
            cells = [c.strip() for c in line.strip('|').split('|')]
            rows[cells[0].strip('`')] = cells[1:]
    return text, rows, json.loads((tmp / 'out/report.json').read_text())


def test_cell_records_identity_and_outcomes(tmp_path):
    cell = write_cell(tmp_path, 'a-gnome', walkthrough={'failures': 0, 'screens': {'welcome': True, 'disk': False}})
    assert cell.pop('date_utc').endswith('Z')
    assert cell == {
        'slug': 'a-gnome', 'ref': 'a:gnome', 'base': 'Base', 'qualify': True, 'guest_mode': 'published',
        'browser_build': 'success', 'verify_guest': 'success', 'job_status': 'success',
        'walkthrough': {'outcome': 'pass', 'failures': 0, 'screens_reached': ['welcome']},
        'run_id': '77', 'attempt': 1, 'sha': SHA}
    assert write_cell(tmp_path, 'ref-stable', qualify=False)['guest_mode'] == 'luks'


def test_qualify_cell_never_claims_an_encrypted_install(tmp_path):
    write_cell(tmp_path, 'a-gnome', walkthrough={'failures': 0, 'screens': {'welcome': True, 'done': True}})
    text, rows, merged = report(tmp_path, ('a-gnome', True))
    assert rows['a:gnome'] == ['pass', 'pass', 'pass (reached: welcome, done)', 'not measured']
    assert merged['editions'][0]['encrypted_install_reboot'] == 'not measured'


def test_failed_build_and_failed_guest_are_reported(tmp_path):
    write_cell(tmp_path, 'a-gnome', build='failure', guest='skipped', job='failure')
    write_cell(tmp_path, 'b-kde', guest='failure', job='failure', walkthrough={'failures': 3, 'screens': {}})
    _, rows, _ = report(tmp_path, ('a-gnome', True), ('b-kde', True))
    assert rows['a:gnome'] == ['fail', 'not run', 'not run', 'not measured']
    assert rows['b:kde'] == ['pass', 'fail', 'fail (3 failed, reached: none)', 'not measured']


def test_luks_cell_carries_the_guest_outcome(tmp_path):
    write_cell(tmp_path, 'good-stable', qualify=False)
    write_cell(tmp_path, 'bad-stable', qualify=False, guest='failure', job='failure')
    _, rows, _ = report(tmp_path, ('good-stable', False), ('bad-stable', False))
    assert rows['good:stable'] == ['pass', 'pass', 'not run', 'pass']
    # One step covers live boot, install and reboot: a failure does not say which.
    assert rows['bad:stable'] == ['pass', 'unknown', 'not run', 'fail']


def test_planned_cell_without_a_result_is_never_dropped(tmp_path):
    write_cell(tmp_path, 'a-gnome')
    broken = tmp_path / 'cells/cell-result-c/cell-result-c.json'
    broken.parent.mkdir()
    broken.write_text('{not json')
    text, rows, merged = report(tmp_path, ('a-gnome', True), ('b-kde', True), ('c-niri', False))
    assert rows['b:kde'] == ['no result'] * 3 + ['not measured']
    assert rows['c:niri'] == ['no result'] * 4
    assert [e['slug'] for e in merged['editions']] == ['a-gnome', 'b-kde', 'c-niri']


def test_no_cell_directory_still_makes_a_full_table(tmp_path):
    _, rows, _ = report(tmp_path, ('a-gnome', True))
    assert rows['a:gnome'] == ['no result'] * 3 + ['not measured']


def test_totals_and_run_identity_stand_above_the_table(tmp_path):
    write_cell(tmp_path, 'a-gnome')
    write_cell(tmp_path, 'b-kde', build='failure', guest='skipped', job='failure')
    text, _, merged = report(tmp_path, ('a-gnome', True), ('b-kde', True), ('c-niri', True))
    head = text[:text.index('| Edition')]
    assert '77' in head and SHA in head and merged['date_utc'][:10] in head
    assert 'Planned editions: 3' in head
    assert 'Browser build: 1 pass, 1 fail, 1 no result' in head
    assert 'Encrypted install and reboot: 3 not measured' in head


def test_latest_attempt_wins(tmp_path):
    write_cell(tmp_path, 'a-gnome', guest='success', attempt=10)
    write_cell(tmp_path, 'a-gnome', guest='failure', job='failure', attempt=9)
    _, rows, _ = report(tmp_path, ('a-gnome', True))
    assert rows['a:gnome'][1] == 'pass'


def test_red_cell_with_passing_columns_is_called_out(tmp_path):
    write_cell(tmp_path, 'a-gnome', job='failure')
    text, _, _ = report(tmp_path, ('a-gnome', True))
    assert 'Failed in another step: `a-gnome`' in text[:text.index('| Edition')]


def test_unreadable_walkthrough_summary_does_not_lose_the_cell(tmp_path):
    assert write_cell(tmp_path, 'a-gnome', walkthrough='{')['walkthrough']['outcome'] == 'unreadable'


# --- workflow wiring ----------------------------------------------------------

def index(name):
    return next(i for i, s in enumerate(STEPS) if s.get('name', '').startswith(name))


def test_cell_result_steps_run_always_and_before_cleanup():
    write, upload, cleanup = index('write cell result'), index('upload cell result'), index('cleanup (')
    assert index('label diagnostic output') < write < upload < cleanup
    assert [s['name'] for s in STEPS[cleanup + 1:]] == ['report failure summary']
    for i in (write, upload):
        condition = STEPS[i]['if']
        assert 'always()' in condition
        assert "strict_roundtrip_test != 'true'" in condition and "inputs.pair != 'true'" in condition
        assert STEPS[i]['timeout-minutes'] <= 5
    assert '${{' not in STEPS[write]['run'], 'matrix values go through env'
    assert STEPS[write]['env']['OUTCOME_VERIFY_GUEST'] == '${{ steps.verify-guest.outcome }}'
    assert '${{ matrix.edition.slug }}' in STEPS[upload]['with']['name']
    assert 'run_attempt' in STEPS[upload]['with']['name']


def test_report_job_is_read_only_and_runs_after_red_cells():
    job = WORKFLOW['jobs']['full-matrix-report']
    assert job['needs'] == ['full-plan', 'full-matrix']
    assert job['permissions'] == {'contents': 'read'}
    condition = job['if']
    for part in ('!cancelled()', "github.event_name == 'workflow_dispatch'", "inputs.run_full == 'true'",
                 "strict_roundtrip_test != 'true'", "inputs.pair != 'true'", "needs.full-plan.result == 'success'"):
        assert part in condition, part
    assert 'needs.full-matrix' not in condition, 'failed cells must not suppress the table'
    text = yaml.safe_dump(job)
    assert 'secrets.' not in text and 'github.token' not in text
    assert all('${{' not in s.get('run', '') for s in job['steps'])
    download = next(s for s in job['steps'] if 'download-artifact' in s.get('uses', ''))
    upload_name = STEPS[index('upload cell result')]['with']['name']
    assert upload_name.startswith(download['with']['pattern'].rstrip('*'))
    script = next(s['run'] for s in job['steps'] if 'full-matrix-report.py' in s.get('run', ''))
    assert 'GITHUB_STEP_SUMMARY' in script
    assert 'upload-artifact' in job['steps'][-1]['uses']


def test_diagnostics_exclude_sockets():
    assert '!luks-verify-*/**/*.sock' in STEPS[index('upload diagnostics')]['with']['path'].split()


# --- the guest check ends before its step cap ---------------------------------

@pytest.mark.skipif(shutil.which('just') is None, reason='just not installed')
@pytest.mark.parametrize('qualify', ['true', 'false'])
def test_guest_check_passes_a_deadline_inside_the_step_cap(tmp_path, qualify):
    """Run the real recipe with stubbed sudo/iso-e2e.sh; sudo drops the caller's environment, as in CI."""
    bins = tmp_path / 'bin'
    bins.mkdir()
    harness = tmp_path / 'harness/scripts/iso-e2e.sh'
    harness.parent.mkdir(parents=True)
    harness.write_text(f'#!/bin/sh\nenv > {tmp_path}/env.txt\necho "$@" > {tmp_path}/args.txt\n')
    harness.chmod(0o755)
    (bins / 'sudo').write_text('#!/bin/sh\ncase "$1" in apt-get|tee|udevadm) cat >/dev/null </dev/null; exit 0;; esac\n'
                               'exec env -i PATH="$PATH" "$@"\n')
    (bins / 'sudo').chmod(0o755)
    (tmp_path / 'a.iso').touch()
    before = int(subprocess.check_output(['date', '+%s']))
    r = subprocess.run(['just', 'full-guest-verify'], cwd=ROOT, text=True, capture_output=True,
                       env={**os.environ, 'PATH': f'{bins}:{os.environ["PATH"]}', 'SLUG': 'a', 'QUALIFY': qualify,
                            'RUNNER_TEMP': str(tmp_path), 'GITHUB_WORKSPACE': str(tmp_path),
                            'TBOX_E2E_IMAGE': 'org/image:tag'})
    assert r.returncode == 0, r.stderr
    after = int(subprocess.check_output(['date', '+%s']))
    seen = dict(line.split('=', 1) for line in (tmp_path / 'env.txt').read_text().splitlines() if '=' in line)
    deadline = int(seen['E2E_WALL_CLOCK_DEADLINE'])
    assert before + 22 * 60 <= deadline <= after + 22 * 60
    cap = STEPS[index('verify guest under QEMU')]['timeout-minutes']
    assert cap == 25, 'the budget is not to be raised'
    args = (tmp_path / 'args.txt').read_text()
    if qualify == 'true':
        assert '--published' in args and 'TBOX_E2E_IMAGE' not in seen
        assert seen['TUNAOS_WALKTHROUGH_INSTALL_TIMEOUT'] == '600'
    else:
        assert '--luks' in args and seen['TBOX_E2E_IMAGE'] == 'org/image:tag'
    # The deadline is taken first, so package installation counts against it.
    body = recipe('full-guest-verify')
    assert body.index('deadline=') < body.index('apt-get')
