"""No workflow publishes to, retains in, or reads credentials for Cloudflare R2.

ISOs are downloadable from GHCR only; the diagnostic retention route is the
GitHub Actions artifact (`retain_iso_artifact`, tests/test_iso_artifact_retention.py).
"""
import os
from pathlib import Path
import re
import subprocess
import sys

import pytest
import yaml

ROOT = Path(__file__).parents[1]
WORKFLOWS = sorted((ROOT / '.github/workflows').glob('*.yml'))
CI = yaml.safe_load((ROOT / '.github/workflows/ci.yml').read_text())
# PyYAML reads the bare `on:` key as the boolean True.
DISPATCH = CI[True]['workflow_dispatch']['inputs']

# R2 credentials, the rclone R2 remote, the R2 S3 endpoint host, and the
# boto3-based candidate writer that used them.
R2_MARKERS = re.compile(r'R2_|\bR2\b|rclone|r2\.cloudflarestorage|retain-browser-candidate|candidate-retention-venv|\bboto3\b')


@pytest.mark.parametrize('workflow', WORKFLOWS, ids=lambda p: p.name)
def test_workflow_has_no_r2_use(workflow):
    hits = [f'{workflow.name}:{n}: {line.strip()}' for n, line in enumerate(workflow.read_text().splitlines(), 1)
            if R2_MARKERS.search(line)]
    assert not hits, '\n'.join(hits)


def test_r2_dispatch_inputs_are_gone():
    assert 'keep_iso' not in DISPATCH
    assert 'retain_candidate' not in DISPATCH
    # The GitHub-artifact retention route stays, off by default.
    assert DISPATCH['retain_iso_artifact']['default'] is False


def test_no_r2_steps_or_secrets_in_full_matrix():
    job = CI['jobs']['full-matrix']
    names = [s.get('name', '') for s in job['steps']]
    assert not any('R2' in n or 'candidate retention' in n or 'diagnostic candidate' in n for n in names), names
    assert 'secrets.' not in yaml.safe_dump(job)
    assert 'retain_candidate' not in str(job['timeout-minutes'])
    assert 'retain_candidate' not in CI['jobs']['full-plan']['if']
    assert CI['permissions'] == {'contents': 'read'}


def test_r2_writer_is_deleted():
    assert not (ROOT / 'scripts/retain-browser-candidate.py').exists()


def plan(env):
    return subprocess.run([sys.executable, 'scripts/plan-full-matrix.py'], cwd=ROOT, env={**os.environ, **env},
                          text=True, capture_output=True)


def test_plan_no_longer_reads_r2_inputs():
    source = (ROOT / 'scripts/plan-full-matrix.py').read_text()
    assert 'KEEP_ISO' not in source and 'RETAIN_CANDIDATE' not in source
    # A leftover RETAIN_CANDIDATE in the environment selects no special route.
    r = plan(dict(RETAIN_CANDIDATE='true', RUN_FULL='true', ONLY='yellowfin-gnome', BENCHMARK='false'))
    assert r.returncode == 0, r.stderr
    assert 'count=1' in r.stdout


def harness_config():
    sys.path.insert(0, str(ROOT / 'harness/scripts'))
    try:
        from lib import tunaos_config
    finally:
        sys.path.pop(0)
    return tunaos_config


def test_harness_config_carries_no_r2_inventory_but_stays_tolerant():
    tunaos_config = harness_config()
    config = tunaos_config.load(ROOT / 'harness/tunaos.toml')
    assert 'retained_r2_isos' not in config['iso_delivery']
    # tunaOS's own tunaos.toml still carries the key; the parser accepts it.
    with_key = {**config, 'iso_delivery': {**config['iso_delivery'], 'retained_r2_isos': ['a.iso']}}
    tunaos_config.validate(with_key)
    bad = {**config, 'iso_delivery': {**config['iso_delivery'], 'retained_r2_isos': ['../x.iso']}}
    with pytest.raises(tunaos_config.ConfigError, match='unsafe ISO basename'):
        tunaos_config.validate(bad)
