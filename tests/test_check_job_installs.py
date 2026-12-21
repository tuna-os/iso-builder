"""Install pin checker recognizes protected jobs and safe install forms."""
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).parents[1]
SCRIPT = ROOT / 'scripts/check-job-installs.py'
FIXTURES = ROOT / 'tests/fixtures/check-job-installs'


def run_checker(workflow, *args):
    return subprocess.run(
        [sys.executable, str(SCRIPT), '--workflow', str(workflow), *args],
        text=True,
        capture_output=True,
        cwd=ROOT,
    )


def test_safe_installs_in_protected_job_pass():
    result = run_checker(FIXTURES / 'pass.yml')
    assert result.returncode == 0, result.stdout + result.stderr


def test_unpinned_installs_in_secret_or_write_jobs_are_reported():
    result = run_checker(FIXTURES / 'fail.yml')
    assert result.returncode == 1
    assert 'secret-job' in result.stdout
    assert 'id-token-job' in result.stdout
    assert 'write-job' in result.stdout
    assert 'pip install pytest==8.3.5' in result.stdout
    assert 'pip install pytest' in result.stdout
    assert 'apt-get install' in result.stdout
    assert 'npm install package' in result.stdout
    assert 'npm install package@1.2.3' in result.stdout
    assert 'go install example.com/tool' in result.stdout
    assert 'go install example.com/tool@v1.2.3' in result.stdout
    assert 'cargo install tool' in result.stdout
    assert 'cargo install tool --version 1.2.3' in result.stdout


def test_report_only_reports_findings_without_failing():
    result = run_checker(FIXTURES / 'fail.yml', '--report-only')
    assert result.returncode == 0
    assert 'secret-job' in result.stdout


def test_ci_runs_checker_in_report_only_nonblocking_mode():
    workflow = yaml.safe_load((ROOT / '.github/workflows/ci.yml').read_text())
    steps = workflow['jobs']['qualification-contract']['steps']
    checker = next(step for step in steps if step.get('name') == 'report unpinned installs in protected jobs')
    assert checker['run'] == 'python scripts/check-job-installs.py --report-only'
    assert checker['continue-on-error'] is True
