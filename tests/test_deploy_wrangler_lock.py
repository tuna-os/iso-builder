"""This repository cannot deploy, and its wrangler is one exact locked version.

tuna-os/escape-hatch is the only deployer of iso.tunaos.org and
relay.tunaos.org (#818). A deploy from here would replace its newer site and
relay, so no workflow may run a wrangler deploy or read the Cloudflare token.

app/ and worker/ still name wrangler. While they do, each names one exact
version, and a lockfile records every package under it with its registry digest.
"""
import json
from pathlib import Path
import re

import pytest

ROOT = Path(__file__).parents[1]
WRANGLER_DIRS = ('app', 'worker')
WORKFLOWS = sorted((ROOT / '.github/workflows').glob('*.y*ml'))
DEPLOY_MARKERS = re.compile(r'\bwrangler\b.*\b(deploy|publish)\b|wrangler-action|CLOUDFLARE_API_TOKEN')
EXACT = re.compile(r'\d+\.\d+\.\d+')


def manifest(directory):
    return json.loads((ROOT / directory / 'package.json').read_text())


def lockfile(directory):
    return json.loads((ROOT / directory / 'package-lock.json').read_text())


@pytest.mark.parametrize('directory', WRANGLER_DIRS)
def test_wrangler_is_one_exact_version(directory):
    wanted = manifest(directory)['devDependencies']['wrangler']
    assert EXACT.fullmatch(wanted), f'{directory}/package.json: wrangler {wanted!r} is a range, not one version'


@pytest.mark.parametrize('directory', WRANGLER_DIRS)
def test_lockfile_records_that_version(directory):
    wanted = manifest(directory)['devDependencies']['wrangler']
    lock = lockfile(directory)
    assert lock['packages']['']['devDependencies'] == {'wrangler': wanted}
    assert lock['packages']['node_modules/wrangler']['version'] == wanted


@pytest.mark.parametrize('directory', WRANGLER_DIRS)
def test_every_locked_package_has_a_registry_digest(directory):
    packages = {name: entry for name, entry in lockfile(directory)['packages'].items() if name}
    assert packages
    for name, entry in packages.items():
        assert entry.get('resolved', '').startswith('https://registry.npmjs.org/'), f'{directory}: {name} is not from the npm registry'
        assert entry.get('integrity', '').startswith('sha512-'), f'{directory}: {name} has no sha512 digest'


def test_app_and_relay_name_the_same_wrangler():
    versions = {manifest(directory)['devDependencies']['wrangler'] for directory in WRANGLER_DIRS}
    assert len(versions) == 1, f'app and worker name different wrangler versions: {sorted(versions)}'


@pytest.mark.parametrize('workflow', WORKFLOWS, ids=lambda p: p.name)
def test_workflow_cannot_deploy(workflow):
    # Join shell line continuations, so a split command is still one line.
    lines = re.sub(r'\\\n\s*', ' ', workflow.read_text()).splitlines()
    hits = [line.strip() for line in lines if DEPLOY_MARKERS.search(line)]
    assert not hits, f'{workflow.name} can deploy; only tuna-os/escape-hatch may:\n' + '\n'.join(hits)
