"""Real-code tests for scripts/retain-iso-artifact.py and its workflow wiring.

Fixtures are tiny byte strings; no storage, network or workflow dispatch.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
import yaml

ROOT = Path(__file__).parents[1]
SCRIPT = ROOT / 'scripts/retain-iso-artifact.py'
spec = importlib.util.spec_from_file_location('iso_artifact', SCRIPT)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
WORKFLOW = yaml.safe_load((ROOT / '.github/workflows/ci.yml').read_text())


def digest(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def measurements(tmp_path, data, qualification='not-assessed', **over):
    rec = {
        'schemaVersion': 1, 'kind': 'diagnostic-build-measurements', 'qualification': qualification,
        'iso': {'sha256': digest(data), 'sizeBytes': len(data)},
        'loadedWasm': {'sha256': digest(b'wasm'), 'sizeBytes': 4},
        'browser': {'product': 'HeadlessChrome/140.0.1.2', 'userAgent': 'fixture'},
        'phasesMs': {'inspect': 1, 'build': 2, 'save': 3},
    }
    if qualification == 'diagnostic-unqualified':
        rec['diagnosticUnqualified'] = {'label': 'diagnostic, unqualified build', 'image': 'tuna-os/skipjack:gnome',
                                        'platform': 'linux/amd64', 'gateReason': 'unqualified (incomplete-qualification-provenance)'}
    rec.update(over)
    path = tmp_path / 'measurements.json'
    path.write_text(json.dumps(rec))
    return path


@pytest.fixture
def iso(tmp_path):
    data = bytes(range(256)) * 20 + b'tail'  # 5124 bytes -> 3 chunks of 2048
    path = tmp_path / 'skipjack-gnome.iso'
    path.write_bytes(data)
    return path, data


def run(*args):
    return subprocess.run([sys.executable, str(SCRIPT), *args], text=True, capture_output=True)


def split(tmp_path, iso, qualification='not-assessed', chunk=2048, out='out', over=None,
          diagnostic_unqualified=None, extra=()):
    path, data = iso
    meas = measurements(tmp_path, data, qualification, **(over or {}))
    if diagnostic_unqualified is None:
        diagnostic_unqualified = qualification == 'diagnostic-unqualified'
    return run('split', '--iso', str(path), '--measurements', str(meas), '--out', str(tmp_path / out),
               '--diagnostic-unqualified', str(diagnostic_unqualified).lower(),
               '--slug', 'skipjack-gnome', '--chunk-bytes', str(chunk), '--run-id', '7', '--run-attempt', '1',
               '--repository', 'tuna-os/iso-builder', '--sha', 'a' * 40, *extra)


def test_split_records_whole_and_per_chunk_hashes(tmp_path, iso):
    r = split(tmp_path, iso)
    assert r.returncode == 0, r.stderr
    data = iso[1]
    manifest = json.loads((tmp_path / 'out/manifest.json').read_text())
    assert json.loads(r.stdout) == manifest
    assert manifest['iso'] == {'sha256': digest(data), 'sizeBytes': len(data)}
    assert manifest['qualification'] == 'not-assessed' and manifest['r2'] is False
    assert [c['sizeBytes'] for c in manifest['chunks']] == [2048, 2048, 1028]
    assert [c['offset'] for c in manifest['chunks']] == [0, 2048, 4096]
    for c in manifest['chunks']:
        part = (tmp_path / 'out' / c['name']).read_bytes()
        assert c['sha256'] == digest(part) and c['sizeBytes'] == len(part)
        assert part == data[c['offset']:c['offset'] + c['sizeBytes']]
    assert manifest['producer'] == {'repository': 'tuna-os/iso-builder', 'runId': '7', 'runAttempt': '1', 'sha': 'a' * 40}
    assert manifest['measurements']['loadedWasm']['sha256'] == digest(b'wasm')


def test_consume_source_matches_a_normal_split_and_removes_the_source(tmp_path, iso):
    path, data = iso
    plain = tmp_path / 'plain'
    plain.mkdir()
    assert split(plain, iso, chunk=1024).returncode == 0
    r = split(tmp_path, iso, chunk=1024, extra=('--consume-source',))
    assert r.returncode == 0, r.stderr
    assert (tmp_path / 'out/manifest.json').read_text() == (plain / 'out/manifest.json').read_text()
    for c in json.loads((plain / 'out/manifest.json').read_text())['chunks']:
        assert (tmp_path / 'out' / c['name']).read_bytes() == (plain / 'out' / c['name']).read_bytes()
    assert not path.exists()
    restored = tmp_path / 'restored.iso'
    r = run('verify', '--dir', str(tmp_path / 'out'), '--expected-sha256', digest(data),
            '--output', str(restored), '--consume')
    assert r.returncode == 0, r.stderr
    assert restored.read_bytes() == data


def test_consume_source_hash_mismatch_writes_and_truncates_nothing(tmp_path, iso):
    path, data = iso
    meas = measurements(tmp_path, b'other bytes')
    r = run('split', '--iso', str(path), '--measurements', str(meas), '--out', str(tmp_path / 'out'),
            '--slug', 'skipjack-gnome', '--chunk-bytes', '1024', '--consume-source')
    assert r.returncode != 0
    assert path.read_bytes() == data
    assert not (tmp_path / 'out').exists() or not any((tmp_path / 'out').iterdir())


def test_round_trip_restores_identical_bytes(tmp_path, iso):
    assert split(tmp_path, iso).returncode == 0
    restored = tmp_path / 'restored.iso'
    r = run('verify', '--dir', str(tmp_path / 'out'), '--expected-sha256', digest(iso[1]), '--output', str(restored))
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)['verified'] is True
    assert restored.read_bytes() == iso[1]


@pytest.mark.skipif(not shutil.which('just'), reason='just not installed')
@pytest.mark.parametrize('strict', [True, False])
def test_recipe_drops_verified_chunks_only_on_the_strict_route(tmp_path, iso, strict):
    """bonito-gnome-nvidia's 16 GB ISO filled the runner while the chunks sat next
    to the reassembled ISO (run 42895481162); strict only reads the manifest after."""
    temp = tmp_path / 'temp'
    temp.mkdir()
    assert split(temp, iso, out='iso-roundtrip').returncode == 0
    env = {**os.environ, 'RUNNER_TEMP': str(temp), 'SLUG': 'skipjack-gnome', 'ARTIFACT': 'a',
           'ISO_SHA256': digest(iso[1]), 'ARTIFACT_ID': '1', 'RETAIN_ISO_ARTIFACT_DAYS': '1',
           'STRICT_ROUNDTRIP_TEST': str(strict).lower(), 'DIAGNOSTIC_UNQUALIFIED': 'false',
           'GITHUB_STEP_SUMMARY': str(tmp_path / 'summary.md'), 'GITHUB_RUN_ID': '7',
           'GITHUB_REPOSITORY': 'tuna-os/iso-builder'}
    r = subprocess.run(['just', 'iso-artifact-verify'], cwd=ROOT, env=env, text=True, capture_output=True)
    assert r.returncode == 0, r.stderr
    left = sorted(p.name for p in (temp / 'iso-roundtrip').iterdir())
    if strict:
        assert left == ['manifest.json']
        assert (temp / 'skipjack-gnome-roundtrip.iso').read_bytes() == iso[1]
    else:
        assert left == ['manifest.json'] + sorted(c['name'] for c in json.loads(
            (temp / 'iso-roundtrip/manifest.json').read_text())['chunks'])


def test_verify_consume_leaves_only_the_manifest(tmp_path, iso):
    """Strict round trips must not hold the chunks and the reassembled ISO at
    once; that second full copy is what exhausted hosted runners (#447)."""
    assert split(tmp_path, iso).returncode == 0
    out = tmp_path / 'out'
    restored = tmp_path / 'restored.iso'
    r = run('verify', '--dir', str(out), '--expected-sha256', digest(iso[1]),
            '--output', str(restored), '--consume')
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)['consumed'] is True
    assert restored.read_bytes() == iso[1]
    assert sorted(p.name for p in out.iterdir()) == ['manifest.json']


def test_consume_requires_an_output(tmp_path, iso):
    assert split(tmp_path, iso).returncode == 0
    r = run('verify', '--dir', str(tmp_path / 'out'), '--consume')
    assert r.returncode != 0 and '--consume requires --output' in r.stderr
    # Refusal happens before any chunk is removed.
    assert len(list((tmp_path / 'out').glob('*.part*'))) == 3


def test_diagnostic_label_is_carried_into_the_manifest(tmp_path, iso):
    r = split(tmp_path, iso, qualification='diagnostic-unqualified')
    assert r.returncode == 0, r.stderr
    manifest = json.loads(r.stdout)
    assert manifest['qualification'] == 'diagnostic-unqualified'
    assert manifest['measurements']['diagnosticUnqualified']['label'] == 'diagnostic, unqualified build'


def test_diagnostic_round_trip_requires_matching_explicit_flag(tmp_path, iso):
    assert split(tmp_path, iso, qualification='diagnostic-unqualified').returncode == 0
    out = tmp_path / 'out'
    refused = run('verify', '--dir', str(out), '--diagnostic-unqualified', 'false')
    assert refused.returncode != 0 and 'diagnostic-unqualified context' in refused.stderr
    restored = tmp_path / 'restored.iso'
    result = run('verify', '--dir', str(out), '--diagnostic-unqualified', 'true',
                 '--expected-sha256', digest(iso[1]), '--output', str(restored))
    assert result.returncode == 0, result.stderr
    assert restored.read_bytes() == iso[1]
    assert json.loads(result.stdout)['qualification'] == 'diagnostic-unqualified'


@pytest.mark.parametrize('qualification,requested', [
    ('not-assessed', True), ('diagnostic-unqualified', False),
])
def test_split_refuses_flag_mismatch_without_writing_artifacts(tmp_path, iso, qualification, requested):
    result = split(tmp_path, iso, qualification=qualification, diagnostic_unqualified=requested)
    assert result.returncode != 0 and 'diagnostic-unqualified context' in result.stderr
    assert not (tmp_path / 'out').exists()


@pytest.mark.parametrize('stale_block', [None, False, {}, {
    'label': 'diagnostic, unqualified build', 'image': 'tuna-os/skipjack:gnome',
    'platform': 'linux/amd64',
}])
def test_observed_retention_refuses_stale_diagnostic_block(tmp_path, iso, stale_block):
    result = split(tmp_path, iso, over={'diagnosticUnqualified': stale_block})
    assert result.returncode != 0 and 'diagnosticUnqualified block' in result.stderr
    assert not (tmp_path / 'out').exists()


def test_verify_refuses_relabeling_old_diagnostic_artifact_as_observed(tmp_path, iso):
    assert split(tmp_path, iso, qualification='diagnostic-unqualified').returncode == 0
    path = tmp_path / 'out/manifest.json'
    manifest = json.loads(path.read_text())
    manifest['qualification'] = 'not-assessed'
    path.write_text(json.dumps(manifest))
    restored = tmp_path / 'not-restored.iso'
    result = run('verify', '--dir', str(path.parent), '--diagnostic-unqualified', 'false',
                 '--output', str(restored))
    assert result.returncode != 0 and 'diagnosticUnqualified block' in result.stderr
    assert not restored.exists()


def test_verify_refuses_diagnostic_context_for_observed_artifact(tmp_path, iso):
    assert split(tmp_path, iso).returncode == 0
    result = run('verify', '--dir', str(tmp_path / 'out'), '--diagnostic-unqualified', 'true')
    assert result.returncode != 0 and 'diagnostic-unqualified context' in result.stderr


def test_verify_refuses_manifest_with_stale_iso_measurement(tmp_path, iso):
    assert split(tmp_path, iso).returncode == 0
    path = tmp_path / 'out/manifest.json'
    manifest = json.loads(path.read_text())
    manifest['measurements']['iso']['sha256'] = digest(b'another ISO')
    path.write_text(json.dumps(manifest))
    result = run('verify', '--dir', str(path.parent))
    assert result.returncode != 0 and 'measurements differ from the retained ISO' in result.stderr


@pytest.mark.parametrize('label', ['qualified', 'verified', '', None])
def test_refuses_any_other_qualification_label(tmp_path, iso, label):
    r = split(tmp_path, iso, qualification=label)
    assert r.returncode != 0 and 'qualification must be one of' in r.stderr


def test_refuses_diagnostic_label_without_diagnostic_block(tmp_path, iso):
    r = split(tmp_path, iso, qualification='diagnostic-unqualified', over={'diagnosticUnqualified': None})
    assert r.returncode != 0 and 'diagnosticUnqualified' in r.stderr


def test_refuses_measurements_of_different_bytes(tmp_path, iso):
    r = split(tmp_path, iso, over={'iso': {'sha256': digest(b'other'), 'sizeBytes': len(iso[1])}})
    assert r.returncode != 0 and 'differ from the browser measurements' in r.stderr
    r = split(tmp_path, iso, out='out2', over={'iso': {'sha256': digest(iso[1]), 'sizeBytes': 1}})
    assert r.returncode != 0 and 'differ from the browser measurements' in r.stderr


def test_refuses_nonempty_output_and_too_many_chunks(tmp_path, iso):
    assert split(tmp_path, iso).returncode == 0
    assert 'not empty' in split(tmp_path, iso).stderr
    r = split(tmp_path, iso, chunk=1024, out='many')
    assert r.returncode == 0  # 6 chunks is fine
    small = tmp_path / 'big.iso'
    small.write_bytes(b'x' * 70 * 1024)
    meas = measurements(tmp_path, small.read_bytes())
    r = run('split', '--iso', str(small), '--measurements', str(meas), '--out', str(tmp_path / 'toomany'),
            '--slug', 'big', '--chunk-bytes', '1024')
    assert r.returncode != 0 and 'exceeds 64' in r.stderr


def test_verify_detects_corruption_truncation_extra_and_wrong_expected_hash(tmp_path, iso):
    assert split(tmp_path, iso).returncode == 0
    out = tmp_path / 'out'
    good = digest(iso[1])
    assert run('verify', '--dir', str(out), '--expected-sha256', digest(b'other')).returncode != 0
    part = out / 'skipjack-gnome.iso.part0001'
    original = part.read_bytes()
    part.write_bytes(bytes([original[0] ^ 0xFF]) + original[1:])  # same size, one byte flipped
    r = run('verify', '--dir', str(out), '--expected-sha256', good)
    assert r.returncode != 0 and 'part0001 differs' in r.stderr
    part.write_bytes(original[:-1])
    assert 'differs from manifest' in run('verify', '--dir', str(out)).stderr
    part.write_bytes(original)
    (out / 'skipjack-gnome.iso.part0009').write_bytes(b'x')
    assert 'unexpected chunk files' in run('verify', '--dir', str(out)).stderr
    (out / 'skipjack-gnome.iso.part0009').unlink()
    (out / 'skipjack-gnome.iso.part0002').unlink()
    assert run('verify', '--dir', str(out)).returncode != 0
    assert not (tmp_path / 'never.iso').exists()


def test_verify_refuses_a_tampered_manifest_label(tmp_path, iso):
    assert split(tmp_path, iso).returncode == 0
    mf = tmp_path / 'out/manifest.json'
    manifest = json.loads(mf.read_text())
    manifest['qualification'] = 'qualified'
    mf.write_text(json.dumps(manifest))
    r = run('verify', '--dir', str(tmp_path / 'out'))
    assert r.returncode != 0 and 'qualification label invalid' in r.stderr


def plan(env):
    return subprocess.run([sys.executable, 'scripts/plan-full-matrix.py'], cwd=ROOT, env={**os.environ, **env}, text=True, capture_output=True)


def valid():
    return dict(RETAIN_ISO_ARTIFACT='true', RUN_FULL='true', ONLY='skipjack-gnome', BENCHMARK='false',
                RETAIN_ISO_ARTIFACT_DAYS='7',
                STRICT_INSTALL_MODE='plain', DIAGNOSTIC_UNQUALIFIED='false', STRICT_ROUNDTRIP_TEST='false',
                PAIR='false')


def test_plan_accepts_any_single_named_cell_without_r2():
    r = plan(valid())
    assert r.returncode == 0, r.stderr
    assert 'count=1' in r.stdout and '"slug": "skipjack-gnome"' in r.stdout


def test_plan_step_writes_matrix_outputs(tmp_path):
    # Runs the workflow's own step command: an output-suppressing invocation
    # once left editions/count empty, so full-matrix was never created.
    pick = next(s for s in WORKFLOW['jobs']['full-plan']['steps'] if s.get('id') == 'pick')
    out = tmp_path / 'github_output'
    r = subprocess.run(['bash', '-e', '-c', pick['run']], cwd=ROOT, text=True, capture_output=True,
                       env={**os.environ, **valid(), 'GITHUB_OUTPUT': str(out)})
    assert r.returncode == 0, r.stderr
    lines = out.read_text().splitlines()
    assert 'count=1' in lines
    assert any(line.startswith('editions=') and '"slug": "skipjack-gnome"' in line for line in lines)


@pytest.mark.parametrize('key,value', [('ONLY', ''), ('ONLY', 'skipjack-gnome,bonito-kde'), ('RUN_FULL', 'false'),
                                       ('BENCHMARK', 'true'), ('RETAIN_ISO_ARTIFACT_DAYS', '0'),
                                       ('RETAIN_ISO_ARTIFACT_DAYS', '91'), ('RETAIN_ISO_ARTIFACT_DAYS', 'x')])
def test_plan_rejects_unbounded_scope(key, value):
    env = valid()
    env[key] = value
    r = plan(env)
    assert r.returncode != 0 and 'ISO artifact retention requires' in r.stderr

@pytest.mark.parametrize('mode,diagnostic', [('plain', 'false'), ('luks', 'true')])
def test_strict_roundtrip_plan_accepts_bounded_observed_or_diagnostic_cell(mode, diagnostic):
    env = valid()
    env.update(STRICT_ROUNDTRIP_TEST='true', STRICT_INSTALL_MODE=mode, DIAGNOSTIC_UNQUALIFIED=diagnostic)
    r = plan(env)
    assert r.returncode == 0, r.stderr
    assert 'count=1' in r.stdout and '"slug": "skipjack-gnome"' in r.stdout


@pytest.mark.parametrize('key,value', [
    ('ONLY', 'bonito-kde'), ('ONLY', 'skipjack-gnome,bonito-kde'),
    ('RUN_FULL', 'false'), ('BENCHMARK', 'true'), ('PAIR', 'true'),
    ('STRICT_INSTALL_MODE', 'plain,luks'), ('STRICT_INSTALL_MODE', ''),
    ('RETAIN_ISO_ARTIFACT', 'false'),
])
@pytest.mark.parametrize('mode,diagnostic', [('plain', 'false'), ('luks', 'true')])
def test_strict_roundtrip_plan_rejects_unbounded_modes(key, value, mode, diagnostic):
    env = valid()
    env.update(STRICT_ROUNDTRIP_TEST='true', STRICT_INSTALL_MODE=mode, DIAGNOSTIC_UNQUALIFIED=diagnostic)
    env[key] = value
    r = plan(env)
    assert r.returncode != 0


@pytest.mark.parametrize('mode,diagnostic', [('plain', 'true'), ('luks', 'false'),
                                           ('plain', 'invalid'), ('both', 'true')])
def test_strict_roundtrip_plan_rejects_mismatched_diagnostic_mode(mode, diagnostic):
    env = valid()
    env.update(STRICT_ROUNDTRIP_TEST='true', STRICT_INSTALL_MODE=mode, DIAGNOSTIC_UNQUALIFIED=diagnostic)
    assert plan(env).returncode != 0


@pytest.mark.parametrize('mode', ['luks', 'both'])
def test_strict_choice_does_not_change_normal_full_route(mode):
    env = valid()
    env.update(RETAIN_ISO_ARTIFACT='false', ONLY='', STRICT_INSTALL_MODE=mode)
    assert plan(env).returncode == 0


@pytest.mark.parametrize('only', ['skipjack-gnome', 'bonito-kde', 'grouper-gnome', 'yellowfin-gnome', 'albacore-gnome'])
def test_strict_both_plan_accepts_one_named_qualify_amd64_cell(only):
    env = valid()
    env.update(STRICT_ROUNDTRIP_TEST='true', STRICT_INSTALL_MODE='both', DIAGNOSTIC_UNQUALIFIED='false', ONLY=only)
    r = plan(env)
    assert r.returncode == 0, r.stderr
    assert 'count=1' in r.stdout and f'"slug": "{only}"' in r.stdout


@pytest.mark.parametrize('key,value', [
    # Reference cells never qualify; one cell only.
    ('ONLY', 'bluefin-dakota'),
    ('ONLY', 'aurora-stable'), ('ONLY', 'bonito-kde,skipjack-gnome'), ('ONLY', ''),
    ('DIAGNOSTIC_UNQUALIFIED', 'true'), ('RUN_FULL', 'false'), ('BENCHMARK', 'true'), ('PAIR', 'true'),
    ('RETAIN_ISO_ARTIFACT', 'false'),
])
def test_strict_both_plan_rejects_unbounded_unqualifiable_or_diagnostic(key, value):
    env = valid()
    env.update(STRICT_ROUNDTRIP_TEST='true', STRICT_INSTALL_MODE='both', DIAGNOSTIC_UNQUALIFIED='false', ONLY='bonito-kde')
    env[key] = value
    assert plan(env).returncode != 0


def test_bound_admits_the_largest_measured_cell():
    # guppy:gnome measured 19,415,322,624 bytes (run 43429581152) and was
    # refused by a 16 GiB bound after a complete build.
    # Falsification: set MAX_ISO_BYTES back to 16 GiB; this fails.
    assert m.MAX_ISO_BYTES >= 19_415_322_624
    assert m.MAX_ISO_BYTES <= m.MAX_CHUNKS * m.DEFAULT_CHUNK_BYTES


@pytest.mark.skipif(not shutil.which('just'), reason='just not installed')
@pytest.mark.parametrize('strict', [True, False])
def test_split_recipe_consumes_the_iso_only_on_the_strict_route(tmp_path, iso, strict):
    temp = tmp_path / 'temp'
    temp.mkdir()
    shutil.copy(iso[0], temp / 'skipjack-gnome.iso')
    meas_dir = tmp_path / 'work/e2e/test-results'
    meas_dir.mkdir(parents=True)
    meas = measurements(tmp_path, iso[1])
    shutil.copy(meas, meas_dir / 'build-measurements-qual-evidence-skipjack-gnome-s1.json')
    out_file = tmp_path / 'gh_output'
    env = {**os.environ, 'RUNNER_TEMP': str(temp), 'SLUG': 'skipjack-gnome',
           'STRICT_ROUNDTRIP_TEST': str(strict).lower(), 'DIAGNOSTIC_UNQUALIFIED': 'false',
           'GITHUB_OUTPUT': str(out_file), 'GITHUB_RUN_ID': '7', 'GITHUB_RUN_ATTEMPT': '1',
           'GITHUB_REPOSITORY': 'tuna-os/iso-builder', 'GITHUB_SHA': 'a' * 40}
    # The recipe uses repo-relative paths, so run it against a justfile copy next to the fixtures.
    work = tmp_path / 'work'
    shutil.copy(ROOT / 'justfile', work / 'justfile')
    (work / 'scripts').symlink_to(ROOT / 'scripts')
    r = subprocess.run(['just', 'iso-artifact-split'], cwd=work, env=env, text=True, capture_output=True)
    assert r.returncode == 0, r.stderr
    assert (temp / 'skipjack-gnome.iso').exists() is (not strict)
    assert (temp / 'iso-artifact/manifest.json').exists()
