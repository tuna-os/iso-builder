"""The engine pin must not fall below tuna-os/tacklebox#608 (issue #822).

#608 lets the live-root generator and tbox-live-root work on an initrd without
/lib/dracut-lib.sh. A floor, not an exact version, so later bumps still pass.
"""

import re
from pathlib import Path

GO_MOD = Path(__file__).resolve().parents[1] / 'native' / 'go.mod'
# Commit time of d5324fb, the merge of tacklebox#608.
FIX_TIME = '20261223142302'


def test_tacklebox_pin_includes_the_no_dracut_lib_fix():
    version = re.search(r'^\s*github\.com/tuna-os/tacklebox (\S+)', GO_MOD.read_text(), re.M)[1]
    pseudo = re.search(r'[.-](\d{14})-[0-9a-f]{12}$', version)
    if pseudo:
        assert pseudo[1] >= FIX_TIME, version
    else:
        release = tuple(int(part) for part in re.match(r'v(\d+)\.(\d+)\.(\d+)', version).groups())
        assert release > (0, 2, 0), version
