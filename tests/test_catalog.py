"""Run browser catalog boundary unit tests in the normal Python CI gate."""
import subprocess
from pathlib import Path


def test_catalog_module():
    subprocess.run(
        ['node', '--test', 'tests/catalog.test.cjs'],
        cwd=Path(__file__).resolve().parents[1], check=True,
    )
