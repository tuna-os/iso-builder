"""#447: hosted-runner disk reclaim and pre-download free-space check recipes."""
import json
import os
from pathlib import Path
import shutil
import subprocess

import pytest

ROOT = Path(__file__).parents[1]
STRICT_REUSE = ROOT / '.github/workflows/strict-reuse.yml'

needs_just = pytest.mark.skipif(shutil.which('just') is None, reason='just not installed')


def install_stubs(tmp_path, free_kb):
    bins = tmp_path / 'bin'
    bins.mkdir(exist_ok=True)
    log = tmp_path / 'calls.log'
    for name in ('sudo', 'docker'):
        stub = bins / name
        stub.write_text(f'#!/bin/sh\nprintf "%s\\n" "{name} $*" >> "$STUB_LOG"\nexit 0\n')
        stub.chmod(0o755)
    df_stub = bins / 'df'
    df_stub.write_text(
        '#!/bin/sh\n'
        'if [ "$1" = "--output=avail" ]; then\n'
        '  printf "   Avail\\n%s\\n" "$STUB_FREE_KB"\n'
        'else\n'
        '  printf "Filesystem Size Used Avail Use%% Mounted on\\n/dev/root 145G 30G 115G 21%% /\\n"\n'
        'fi\n'
    )
    df_stub.chmod(0o755)
    return {
        **os.environ,
        'PATH': f'{bins}:{os.environ["PATH"]}',
        'RUNNER_TEMP': str(tmp_path),
        'STUB_LOG': str(log),
        'STUB_FREE_KB': str(free_kb),
    }, log


@needs_just
def test_hosted_disk_reclaim_removes_toolchains_outside_runner_temp(tmp_path):
    env, log = install_stubs(tmp_path, free_kb=100 * 1024 * 1024)
    r = subprocess.run(['just', 'hosted-disk-reclaim'], cwd=ROOT, env=env, text=True, capture_output=True)
    assert r.returncode == 0, r.stderr
    calls = log.read_text()
    assert 'sudo rm -rf /usr/share/dotnet' in calls
    assert '/usr/lib/jvm' in calls
    assert 'docker system prune --all --force' in calls
    assert 'sudo apt-get clean' in calls
    assert str(tmp_path) not in calls and 'RUNNER_TEMP' not in calls


@needs_just
def test_hosted_disk_check_warns_only_when_free_space_is_below_threshold(tmp_path):
    size_json = tmp_path / 'size.json'
    size_json.write_text(json.dumps({'iso': {'sizeBytes': 16 * 1024 ** 3}}))

    low_env, _ = install_stubs(tmp_path, free_kb=18 * 1024 * 1024)
    low_env['ISO_SIZE_JSON'] = str(size_json)
    low = subprocess.run(['just', 'hosted-disk-check'], cwd=ROOT, env=low_env, text=True, capture_output=True)
    assert low.returncode == 0, low.stderr
    assert '::warning::only 18 GiB free for a 16 GiB ISO' in low.stdout
    assert 'runner=karnataka-gpu (#447)' in low.stdout

    ok_env, _ = install_stubs(tmp_path, free_kb=40 * 1024 * 1024)
    ok_env['ISO_SIZE_JSON'] = str(size_json)
    ok = subprocess.run(['just', 'hosted-disk-check'], cwd=ROOT, env=ok_env, text=True, capture_output=True)
    assert ok.returncode == 0, ok.stderr
    assert '::warning::' not in ok.stdout


@needs_just
def test_hosted_disk_check_exits_zero_when_size_json_is_absent(tmp_path):
    env, _ = install_stubs(tmp_path, free_kb=1024)
    env['ISO_SIZE_JSON'] = str(tmp_path / 'missing.json')
    r = subprocess.run(['just', 'hosted-disk-check'], cwd=ROOT, env=env, text=True, capture_output=True)
    assert r.returncode == 0, r.stderr
    assert '::warning::' not in r.stdout


def test_strict_reuse_reclaims_and_checks_hosted_disk_before_downloading_iso():
    text = STRICT_REUSE.read_text()
    evidence = text.index("name: download the producer's browser evidence")
    reclaim = text.index('name: free hosted-runner disk before round trip and guest')
    check = text.index('name: check free disk for the strict guest')
    chunks = text.index("name: download the producer's ISO chunks")
    assert evidence < reclaim < check < chunks
    assert 'just hosted-disk-reclaim' in text[reclaim:check]
    assert 'just hosted-disk-check' in text[check:chunks]
    assert 'build-measurements-qual-evidence-${SLUG}-s1.json' in text[check:chunks]
