"""ci.yml contract: native-linux runs the Xvfb GUI walkthrough smoke check."""
from pathlib import Path
import subprocess

import yaml

ROOT = Path(__file__).parents[1]
WORKFLOW = yaml.safe_load((ROOT / '.github/workflows/ci.yml').read_text())
WALKTHROUGH = ROOT / 'native/e2e/walkthrough.sh'


def test_native_linux_installs_walkthrough_deps():
    steps = WORKFLOW['jobs']['native-linux']['steps']
    install = next(s for s in steps if s.get('name') == 'install GUI toolkit deps')['run']
    packages = {
        argument.split('=', 1)[0]
        for argument in install.replace('\\', ' ').split()
    }
    assert {'xvfb', 'xdotool', 'x11-apps', 'netpbm', 'imagemagick'} <= packages


def test_native_linux_runs_walkthrough_after_build_and_uploads_on_failure():
    steps = WORKFLOW['jobs']['native-linux']['steps']
    by_name = {s.get('name'): i for i, s in enumerate(steps)}
    assert by_name['go build'] < by_name['e2e smoke (Xvfb walkthrough)'] < by_name['upload walkthrough screenshots']

    smoke = steps[by_name['e2e smoke (Xvfb walkthrough)']]
    assert smoke['working-directory'] == 'native'
    assert './e2e/walkthrough.sh' in smoke['run']

    upload = steps[by_name['upload walkthrough screenshots']]
    assert upload['if'] == 'failure()'
    assert upload['uses'].startswith('actions/upload-artifact@')
    assert upload['with']['name'] == 'native-walkthrough'


def test_walkthrough_script_is_valid_bash_and_has_assertions():
    assert WALKTHROUGH.exists()
    subprocess.run(['bash', '-n', str(WALKTHROUGH)], check=True)
    text = WALKTHROUGH.read_text()
    assert 'assert_app_alive' in text
    assert 'cmp -s' in text


def test_walkthrough_capture_strips_png_timestamps():
    # Without -strip, convert embeds date chunks, so `cmp -s` between
    # screenshots differs even when the pixels are identical.
    line = next(l for l in WALKTHROUGH.read_text().splitlines() if l.lstrip().startswith("convert "))
    assert '-strip' in line
