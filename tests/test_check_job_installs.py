"""Install pin checker recognizes protected jobs and safe install forms."""
import importlib.util
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).parents[1]
SCRIPT = ROOT / 'scripts/check-job-installs.py'
FIXTURES = ROOT / 'tests/fixtures/check-job-installs'
SPEC = importlib.util.spec_from_file_location('check_job_installs', SCRIPT)
CHECKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECKER)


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


def test_unpinned_installs_in_all_jobs_are_reported():
    result = run_checker(FIXTURES / 'fail.yml')
    assert result.returncode == 1
    assert 'secret-job' in result.stdout
    assert 'id-token-job' in result.stdout
    assert 'write-job' in result.stdout
    assert 'unprotected-job' in result.stdout
    assert 'pip install pytest==8.3.5' in result.stdout
    assert 'pip install pytest' in result.stdout
    assert 'pip --disable-pip-version-check install boto3' in result.stdout
    assert 'apt install' in result.stdout
    assert 'apt-get install' in result.stdout
    assert 'npm install package' in result.stdout
    assert 'npm install package@1.2.3' in result.stdout
    assert 'go install example.com/tool' in result.stdout
    assert 'go install example.com/tool@v1.2.3' in result.stdout
    assert 'cargo install tool' in result.stdout
    assert 'cargo install tool --version 1.2.3' in result.stdout
    assert 'pip install pytest PyYAML' in result.stdout


def test_report_only_reports_findings_without_failing():
    result = run_checker(FIXTURES / 'fail.yml', '--report-only')
    assert result.returncode == 0
    assert 'secret-job' in result.stdout


def test_prefixed_install_checks_all_package_arguments():
    command = 'env PIP_NO_CACHE_DIR=1 pip install unpinned-package pinned-package==1.2.3'
    match, sliced_command = CHECKER.install_commands(command)[0]

    assert not CHECKER._safe_install(match, sliced_command)


def test_all_workflows_report_unpinned_installs():
    result = subprocess.run(
        [sys.executable, str(SCRIPT), '--report-only'],
        text=True,
        capture_output=True,
        cwd=ROOT,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'qualification-contract' in result.stdout
    assert 'pip install pytest PyYAML' in result.stdout


def test_full_matrix_reports_unpinned_install_in_invoked_just_recipe():
    findings = CHECKER.check_workflow(ROOT / '.github/workflows/ci.yml')

    assert any(
        'job full-matrix' in finding and 'apt-get install' in finding
        for finding in findings
    ), findings


def test_ci_runs_checker_in_report_only_mode():
    workflow = yaml.safe_load((ROOT / '.github/workflows/ci.yml').read_text())
    steps = workflow['jobs']['qualification-contract']['steps']
    checker = next(step for step in steps if step.get('name') == 'report install pin findings')
    assert checker['run'] == 'python scripts/check-job-installs.py --report-only'
    assert 'continue-on-error' not in checker
