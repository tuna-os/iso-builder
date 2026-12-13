"""Every Go module of this repository has its tests run by CI.

`go test ./...` covers only the module it starts in. A module that another
one uses through a `replace` directive to a directory (native/go.mod uses
../safedrives) keeps its own tests, and no step runs them unless a step starts
in that directory. The `changes` job must also start the Go jobs when such a
module changes, because the native apps are built from it.
"""
from fnmatch import fnmatchcase
from pathlib import Path
import re
import subprocess

import yaml

ROOT = Path(__file__).parents[1]
CI = yaml.safe_load((ROOT / '.github/workflows/ci.yml').read_text())


def go_modules_with_tests():
    names = subprocess.run(['git', 'ls-files', '-z'], cwd=ROOT, check=True,
                           capture_output=True, text=True).stdout.split('\0')
    modules = sorted(Path(name).parent.as_posix() for name in names if Path(name).name == 'go.mod')
    return [module for module in modules
            if any(name.startswith(module + '/') and name.endswith('_test.go') for name in names)]


def directories_where_ci_runs_go_test():
    return {step.get('working-directory')
            for job in CI['jobs'].values() for step in job.get('steps', [])
            if re.search(r'\bgo test\b', step.get('run', ''))}


def patterns_that_start_the_go_jobs():
    script = next(step['run'] for step in CI['jobs']['changes']['steps'] if step.get('id') == 'sel')
    arms = re.findall(r'^\s*([^\s()]+)\)\s*(.*?);;', script, re.M)
    return [pattern for patterns, body in arms if 'native=true' in body for pattern in patterns.split('|')]


def test_the_repository_has_the_modules_we_know_about():
    assert {'native', 'safedrives'} <= set(go_modules_with_tests())


def test_ci_runs_go_test_in_every_module_that_has_tests():
    missing = [module for module in go_modules_with_tests()
               if module not in directories_where_ci_runs_go_test()]
    assert not missing, f'no CI step runs `go test` in: {missing}'


def test_every_native_os_job_runs_go_test_in_every_module():
    expected = set(go_modules_with_tests())
    for job_name in ('native-linux', 'native-windows', 'native-macos'):
        tested = {step.get('working-directory')
                  for step in CI['jobs'][job_name].get('steps', [])
                  if re.search(r'\bgo test\b', step.get('run', ''))}
        missing = sorted(expected - tested)
        assert not missing, f'{job_name} skips `go test` in: {missing}'


def test_a_change_in_any_go_module_starts_the_go_jobs():
    patterns = patterns_that_start_the_go_jobs()
    assert patterns, 'the changes job has no case arm that sets native=true'
    skipped = [module for module in go_modules_with_tests()
               if not any(fnmatchcase(f'{module}/file.go', pattern) for pattern in patterns)]
    assert not skipped, f'a change under these modules starts no Go job: {skipped}'
