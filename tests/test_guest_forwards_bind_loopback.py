"""A port that QEMU forwards to a guest listens on the loopback address only.

QEMU user networking forwards a host port to a guest with `hostfwd=`. When the
host address in that option is empty, QEMU listens on every interface of the
host. The guests here are the macOS helper VM, which has the selected drive
attached raw, and the live and installed systems under test, which accept the
known test passwords. Every program in this repository that connects to a
forwarded port dials 127.0.0.1, so no forward needs a wider address.
"""
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).parents[1]
FORWARD = re.compile(r'hostfwd=(?:tcp|udp):([^:\s"\',]*):')
LOOPBACK = {'127.0.0.1'}
# Suffixes of the files that can start QEMU: programs, scripts and recipes.
SOURCES = ('.go', '.sh', '.py', '.js', '.cjs', '.mjs', '.yml', '.yaml', 'justfile', 'Justfile')


def tracked_sources():
    names = subprocess.run(['git', 'ls-files', '-z'], cwd=ROOT, check=True,
                           capture_output=True, text=True).stdout.split('\0')
    here = Path(__file__).relative_to(ROOT).as_posix()
    return [name for name in names if name.endswith(SOURCES) and name != here]


def forwards(text):
    """Host address of every hostfwd option in `text`, with its line number."""
    return [(number, match.group(1))
            for number, line in enumerate(text.splitlines(), 1)
            for match in FORWARD.finditer(line)]


def test_the_search_reads_a_forward():
    assert forwards('-netdev user,id=n,hostfwd=tcp::2222-:22') == [(1, '')]
    assert forwards('a\n"hostfwd=udp:0.0.0.0:53-:53"') == [(2, '0.0.0.0')]
    assert forwards('hostfwd=tcp:127.0.0.1:%d-:22') == [(1, '127.0.0.1')]
    assert forwards('# the hostfwd connection is reset') == []


def test_every_forward_names_the_loopback_address():
    found = {name: forwards((ROOT / name).read_text(errors='replace')) for name in tracked_sources()}
    found = {name: hits for name, hits in found.items() if hits}
    # The helper VM and the strict harness both forward the guest's SSH port.
    assert 'native/exec_darwin.go' in found and 'harness/scripts/iso-e2e.sh' in found, sorted(found)
    wide = [f'{name}:{number} host address {host!r}'
            for name, hits in found.items() for number, host in hits if host not in LOOPBACK]
    assert not wide, 'hostfwd listens beyond loopback:\n' + '\n'.join(wide)
