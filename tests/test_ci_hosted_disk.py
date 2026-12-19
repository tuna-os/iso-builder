"""#447: hosted runners reclaim disk between the browser build and the strict guest."""
from pathlib import Path

import yaml

CI = Path(__file__).parents[1] / '.github/workflows/ci.yml'
STRICT_REUSE = Path(__file__).parents[1] / '.github/workflows/strict-reuse.yml'


def steps(path=CI, job='full-matrix'):
    wf = yaml.safe_load(path.read_text())
    return wf['jobs'][job]['steps']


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


def test_strict_reuse_reclaims_and_checks_hosted_disk_before_downloading_iso():
    s = steps(STRICT_REUSE, 'strict-reuse')
    names = [x.get('name') for x in s]
    evidence = names.index("download the producer's browser evidence (ISO hash, measurements)")
    reclaim = names.index('free hosted-runner disk before round trip and guest')
    check = names.index('check free disk for the strict guest')
    chunks = names.index("download the producer's ISO chunks")
    assert evidence < reclaim < check < chunks
    assert "!= 'karnataka-gpu'" in s[reclaim]['if']
    assert "!= 'karnataka-gpu'" in s[check]['if']
    assert 'just hosted-disk-reclaim' in s[reclaim]['run']
    assert 'just hosted-disk-check' in s[check]['run']
    assert 'build-measurements-qual-evidence-${SLUG}-s1.json' in s[check]['run']


def test_failed_disk_check_skips_download_verify_and_guest():
    """always() stays true after a failure, so each strict step must test the
    disk check's outcome itself or ci.yml downloads 16-19 GB into ENOSPC."""
    s = steps()
    by_name = {x.get('name'): x for x in s}
    assert by_name['check free disk for the strict guest'].get('id') == 'hosted-disk-check'
    for name in (
        'download ISO artifact again',
        'verify ISO artifact round trip',
        'prepare strict inputs from round-tripped media receipts',
        'verify exact retained ISO under current strict harness',
    ):
        assert "steps.hosted-disk-check.outcome != 'failure'" in by_name[name]['if'], name
    for name in ('retain ISO as GitHub artifact', 'upload ISO chunks'):
        if name in by_name:
            assert 'hosted-disk-check' not in str(by_name[name].get('if', '')), name


def test_gpu_build_drops_profile_and_reclaims_before_split_without_pre_build_reclaim():
    s = steps(CI, 'full-gpu-build')
    names = [x.get('name') for x in s]
    build = next(i for i, x in enumerate(s) if x.get('id') == 'browser-build')
    profile = names.index('drop browser profile')
    reclaim = names.index('reclaim hosted-runner disk')
    split = names.index('retain ISO as GitHub artifact (chunked, sha256-verified)')
    assert build < profile < reclaim < split
    assert 'pw-profile-' in s[profile]['run']
    assert s[reclaim]['run'].strip() == 'just hosted-disk-reclaim'
    assert 'hosted-disk-reclaim' not in ' '.join(x.get('run', '') for x in s[:build])


def test_split_step_passes_strict_roundtrip_test_in_both_jobs():
    for job in ('full-gpu-build', 'full-matrix'):
        step = next(x for x in steps(CI, job)
                    if x.get('name') == 'retain ISO as GitHub artifact (chunked, sha256-verified)')
        assert step['run'] == 'just iso-artifact-split'
        assert step['env']['STRICT_ROUNDTRIP_TEST'] == '${{ github.event.inputs.strict_roundtrip_test }}'
