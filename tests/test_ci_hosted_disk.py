"""#447: hosted runners reclaim disk between the browser build and the strict guest."""
from pathlib import Path

import yaml

CI = Path(__file__).parents[1] / '.github/workflows/ci.yml'


def steps():
    wf = yaml.safe_load(CI.read_text())
    return wf['jobs']['full-matrix']['steps']


def test_reclaim_runs_after_build_before_roundtrip_and_skips_karnataka():
    s = steps()
    names = [x.get('name') for x in s]
    i = names.index('free hosted-runner disk before round trip and guest')
    assert names.index('upload ISO chunks') < i < names.index('download ISO artifact again')
    step = s[i]
    assert "!= 'karnataka-gpu'" in step['if']
    assert 'RUNNER_TEMP' not in step['run'] and '_temp' not in step['run']


def test_free_disk_check_precedes_guest_and_skips_karnataka():
    s = steps()
    names = [x.get('name') for x in s]
    i = names.index('check free disk for the strict guest')
    assert names.index('free hosted-runner disk before round trip and guest') < i < names.index('download ISO artifact again')
    assert i < names.index('verify exact retained ISO under current strict harness')
    assert "!= 'karnataka-gpu'" in s[i]['if']


def test_free_disk_check_uses_manifest_size_not_the_dropped_original():
    """The strict route deletes <slug>.iso before the round trip. The old
    check read that missing path and exited 0, so it never warned (#447).
    This check runs before the download and uses this job's split manifest:
    the chunks then replace that many free bytes, and verification consumes
    them into one ISO rather than leaving a second full copy."""
    s = steps()
    step = next(x for x in s if x.get('name') == 'check free disk for the strict guest')
    run = step['run']
    assert '$SLUG.iso' not in run
    assert 'iso-artifact-manifest.json' in run
    assert 'iso_kb * 2' not in run
