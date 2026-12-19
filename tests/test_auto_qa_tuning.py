"""ACMM L4 auto-qa-tuning: the committed policy must stay real and safe.

The tuner is proposal-only: CI runs its tests, never its output. These
contract tests keep `.github/auto-qa-tuning.json` pointed at workflows and
jobs that exist, and keep the self-tuning surface out of the workflows so
untrusted run outcomes cannot change CI.
"""
import json
from pathlib import Path
import shutil
import subprocess

import pytest
import yaml

ROOT = Path(__file__).parents[1]
CONFIG = ROOT / '.github' / 'auto-qa-tuning.json'
TUNER = ROOT / 'scripts' / 'auto-qa-tuner.mjs'

needs_node = pytest.mark.skipif(shutil.which('node') is None, reason='node not installed')


def policy():
    return json.loads(CONFIG.read_text())


def workflow_jobs(filename):
    doc = yaml.safe_load((ROOT / filename).read_text())
    return doc.get('jobs') or {}


def test_policy_is_present_and_proposal_only():
    cfg = policy()
    assert cfg['version'] == 1
    assert cfg['mode'] == 'proposal-only'
    assert cfg['window_days'] > 0
    assert cfg['min_sample_runs'] > 0
    assert cfg['step'] > 0
    assert cfg['gates']


def test_each_gate_names_a_real_workflow_and_job():
    for gate in policy()['gates']:
        assert (ROOT / gate['workflow']).is_file(), gate['name']
        if 'job' in gate:
            assert gate['job'] in workflow_jobs(gate['workflow']), gate['name']


def test_thresholds_are_bounded_and_start_at_the_same_policy():
    for gate in policy()['gates']:
        assert 0 <= gate['min_threshold'] <= gate['alert_threshold'] <= gate['max_threshold'] <= 1
        assert gate['max_threshold'] - gate['min_threshold'] <= 0.5


def test_workflow_gates_cover_the_required_checks():
    jobs = {gate['job'] for gate in policy()['gates'] if 'job' in gate}
    assert {'qualification-contract', 'native-linux', 'wasm'} <= jobs


def test_no_workflow_runs_the_tuner_or_writes_the_policy():
    for path in (ROOT / '.github' / 'workflows').glob('*.yml'):
        text = path.read_text()
        assert 'auto-qa-tuner' not in text, path.name
        assert 'auto-qa-tuning.json' not in text, path.name


@needs_node
def test_tuner_accepts_the_committed_policy(tmp_path):
    obs = tmp_path / 'observations.json'
    cfg = policy()
    obs.write_text(json.dumps({
        gate['name']: {'runs': 1, 'failures': 0} for gate in cfg['gates']
    }))
    result = subprocess.run(
        ['node', str(TUNER), '--config', str(CONFIG), '--observations', str(obs)],
        cwd=ROOT, text=True, capture_output=True,
    )
    assert result.returncode == 0, result.stderr
    assert 'insufficient-data' in result.stdout


@needs_node
def test_tuner_never_proposes_a_looser_threshold(tmp_path):
    cfg = policy()
    for gate in cfg['gates']:
        gate['alert_threshold'] = gate['max_threshold']
    config = tmp_path / 'tuning.json'
    config.write_text(json.dumps(cfg))
    obs = tmp_path / 'observations.json'
    obs.write_text(json.dumps({
        gate['name']: {'runs': cfg['min_sample_runs'], 'failures': 0} for gate in cfg['gates']
    }))
    result = subprocess.run(
        ['node', str(TUNER), '--config', str(config), '--observations', str(obs), '--apply'],
        cwd=ROOT, text=True, capture_output=True,
    )
    assert result.returncode == 1, result.stderr
    tuned = json.loads(config.read_text())
    for original, gate in zip(cfg['gates'], tuned['gates']):
        assert gate['alert_threshold'] <= original['alert_threshold']
        assert gate['alert_threshold'] >= gate['min_threshold']