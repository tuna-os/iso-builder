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


def test_apt_install_in_protected_job_passes(tmp_path):
    workflow = tmp_path / 'apt.yml'
    workflow.write_text(
        'jobs:\n'
        '  protected:\n'
        '    permissions:\n'
        '      id-token: write\n'
        '    steps:\n'
        '      - run: sudo apt-get install -y --no-install-recommends package\n'
    )
    result = run_checker(workflow)
    assert result.returncode == 0, result.stdout + result.stderr


def test_apt_install_local_deb_in_protected_job_fails(tmp_path):
    workflow = tmp_path / 'apt.yml'
    workflow.write_text(
        'jobs:\n'
        '  protected:\n'
        '    permissions:\n'
        '      id-token: write\n'
        '    steps:\n'
        '      - run: sudo apt-get install -y ./untrusted.deb\n'
    )
    result = run_checker(workflow)
    assert result.returncode == 1, result.stdout + result.stderr


def test_unversioned_apt_install_in_unprotected_job_passes(tmp_path):
    workflow = tmp_path / 'apt.yml'
    workflow.write_text(
        'jobs:\n'
        '  unprotected:\n'
        '    steps:\n'
        '      - run: sudo apt-get install -y package\n'
    )
    result = run_checker(workflow)
    assert result.returncode == 0, result.stdout + result.stderr


def test_exact_version_apt_install_in_unprotected_job_passes(tmp_path):
    workflow = tmp_path / 'apt.yml'
    workflow.write_text(
        'jobs:\n'
        '  unprotected:\n'
        '    steps:\n'
        '      - run: sudo apt-get install -y package=1.2.3-1\n'
    )
    result = run_checker(workflow)
    assert result.returncode == 0, result.stdout + result.stderr


def test_nonliteral_apt_package_is_rejected_in_all_jobs():
    # An expansion could name a local .deb, which no signed metadata covers.
    for command in (
        'apt-get install -y package=$PACKAGE_VERSION',
        'apt-get install -y "$PACKAGE"',
        'apt-get install -y ${PACKAGE}',
    ):
        commands = CHECKER.install_commands(command)
        assert len(commands) == 1, command
        for privileged in (True, False):
            assert not CHECKER._safe_install(*commands[0], privileged=privileged), (command, privileged)


def test_apt_authentication_disabling_options_fail_in_all_jobs(tmp_path):
    for option in (
        '--allow-unauthenticated',
        '--allow-insecure-repositories',
        '-o Acquire::AllowInsecureRepositories=true',
        '-oAcquire::AllowInsecureRepositories=true',
        '-o APT::Get::AllowUnauthenticated=true',
    ):
        for job, permissions in (
            ('protected', '    permissions:\n      id-token: write\n'),
            ('unprotected', ''),
        ):
            workflow = tmp_path / 'apt.yml'
            workflow.write_text(
                'jobs:\n'
                f'  {job}:\n'
                f'{permissions}'
                '    steps:\n'
                f'      - run: sudo apt-get install {option} -y package\n'
            )
            result = run_checker(workflow)
            assert result.returncode == 1, (job, option, result.stdout + result.stderr)


def test_apt_authentication_disabling_option_before_install_fails(tmp_path):
    workflow = tmp_path / 'apt.yml'
    workflow.write_text(
        'jobs:\n'
        '  unprotected:\n'
        '    steps:\n'
        '      - run: sudo apt-get -o Acquire::AllowInsecureRepositories=true install package\n'
    )

    result = run_checker(workflow)

    assert result.returncode == 1, result.stdout + result.stderr


def test_apt_config_file_is_rejected_in_all_jobs(tmp_path):
    for job, permissions in (
        ('protected', '    permissions:\n      id-token: write\n'),
        ('unprotected', ''),
    ):
        for option in (
            '-c ./insecure.conf',
            '-c./insecure.conf',
            '--config-file ./insecure.conf',
            '--config-file=./insecure.conf',
        ):
            workflow = tmp_path / 'apt.yml'
            workflow.write_text(
                'jobs:\n'
                f'  {job}:\n'
                f'{permissions}'
                '    steps:\n'
                f'      - run: sudo apt-get {option} install -y package\n'
            )
            result = run_checker(workflow)
            assert result.returncode == 1, (job, option, result.stdout + result.stderr)


def test_apt_config_overrides_are_rejected_in_all_jobs():
    for command in (
        'apt-get -o Dir::Etc::trusted=/tmp/attacker.gpg '
        '-o Dir::Etc::sourcelist=/tmp/attacker.list install package=1.2.3',
        'apt-get install -o Dir::Etc::trustedparts=/tmp/keys package=1.2.3',
        'apt-get install -oDir::Etc::sourceparts=/tmp/sources package=1.2.3',
        'apt-get install --option Dir::Etc=/tmp/apt package=1.2.3',
        'apt-get install --option=Dir::Etc=/tmp/apt package=1.2.3',
        'apt-get --option=Dir::Etc=/tmp/apt install package=1.2.3',
        'apt-get -yo Dir::Etc=/tmp/apt install package=1.2.3',
        'apt-get install -yqqoDir::Etc=/tmp/apt package=1.2.3',
        'apt-get -yc /tmp/apt.conf install package=1.2.3',
        'apt-get -o "Dir::Etc = /tmp/apt" install package=1.2.3',
    ):
        commands = CHECKER.install_commands(command)
        assert len(commands) == 1, command
        for privileged in (True, False):
            assert not CHECKER._safe_install(*commands[0], privileged=privileged), (command, privileged)


def test_apt_options_without_config_overrides_pass():
    for command in (
        'apt-get -qq update && apt-get install -y package=1.2.3',
        'apt-get -y -t noble-proposed install package=1.2.3',
        'apt-get install -tnoble-proposed -q=2 package=1.2.3',
    ):
        commands = CHECKER.install_commands(command)
        assert len(commands) == 1, command
        for privileged in (True, False):
            assert CHECKER._safe_install(*commands[0], privileged=privileged), (command, privileged)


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


def test_all_workflows_have_no_unpinned_installs():
    result = subprocess.run(
        [sys.executable, str(SCRIPT)],
        text=True,
        capture_output=True,
        cwd=ROOT,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'FLAG:' not in result.stdout


def test_apt_install_in_invoked_just_recipe_is_allowed():
    findings = CHECKER.check_workflow(ROOT / '.github/workflows/ci.yml')

    assert not findings, findings


def test_ci_runs_checker_as_required_check():
    workflow = yaml.safe_load((ROOT / '.github/workflows/ci.yml').read_text())
    steps = workflow['jobs']['qualification-contract']['steps']
    checker = next(step for step in steps if step.get('name') == 'check install pins')
    assert checker['run'] == 'python scripts/check-job-installs.py'
    assert 'continue-on-error' not in checker


def test_repository_apt_installs_do_not_pin_versions():
    """Ubuntu drops superseded versions from its indexes, so an exact pin starts to fail."""
    scripts = list(CHECKER.just_recipes().values())
    for path in (ROOT / '.github/workflows').glob('*.yml'):
        for job in yaml.safe_load(path.read_text())['jobs'].values():
            scripts += [step['run'] for step in job.get('steps') or [] if 'run' in step]
    commands = [
        command
        for script in scripts
        for match, command in CHECKER.install_commands(script)
        if match.group().startswith('apt')
    ]
    assert commands
    pinned = [
        (command, argument)
        for command in commands
        for argument in command.split()
        if not argument.startswith('-') and '=' in argument
    ]
    assert not pinned, pinned
