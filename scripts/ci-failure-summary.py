#!/usr/bin/env python3
"""Short failure summary for a failed qualification job (#447).

Run with `python3 -I`. Writes at most 12 lines to --out and appends them to
$GITHUB_STEP_SUMMARY. Never fails: every error is swallowed and the exit is 0.
"""
import argparse
import collections
import glob
import json
import os
import re
import shutil
import sys

MAX_LINES = 12
MAX_WIDTH = 200
# A workflow command prefix; printed again, the runner would act on it.
COMMAND = re.compile(r'^\s*(?:::(?:error|warning)\b.*?::\s*)+')
# Terminal escapes in the guest serial log: OSC and other strings, CSI, the rest.
ANSI = re.compile(r'\x1b[\]PX^_][^\x07\x1b\n]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]')
CONTROL = re.compile(r'[\x00-\x08\x0b-\x1f\x7f]')
# Serial lines that explain a failed boot. SYSTEMD_UNIT lines name the units
# that failed, mostly as a consequence, so CAUSES go first when space is short.
SYSTEMD_UNIT = re.compile(r'^\s*\[\s*(?:FAILED|DEPEND)\s*\]|\bsystemd\[\d+\]:')
CAUSES = (
    re.compile(r'Tacklebox:.*(?:FATAL|WARNING|ERROR|cannot|not found|did not appear|failed|blocked)'),
    re.compile(r'^(?=.*\b(?:overlay|overlayfs|erofs|squashfs|isofs|loop\d*|sr0)\b)'
               r'.*(?:\berror\b|fail|cannot|can\'t|unable|invalid|unsupported|not supported|unknown|corrupt)', re.I),
    re.compile(r'(?:^|[\s:])mount(?:\[\d+\])?: (?!.*mounted read-only)'),
    re.compile(r'Kernel panic'),
)
CONSEQUENCES = re.compile(r'Failed to |Dependency failed|emergency (?:mode|shell)', re.I)
# The harness marks these when the SSH login to the guest fails.
SSHD_EVIDENCE = 'sshd-evidence: '
# The words in which sshd, and those around it, say why a login was refused.
SSHD_FAILURE = re.compile(
    r"denied|refused|fail|fatal|error|unable|cannot|could not|not (?:allowed|permitted|in )|unpermitted|unsupported"
    r"|invalid|exceeded|too many|expired|locked|bad (?:owner|permissions)|no such|no hostkeys", re.I)
SSHD_MENTION = re.compile(r'authorized|credential|\.ssh|roothome|ssh_home_t|host ?keys?|publickey', re.I)
# What every boot says about its units and listeners.
SSHD_ROUTINE = re.compile(
    r'^sshd-evidence: \w+: \s*(?:\[\s*\d+\.\d+\]\s*)?(?:systemd\[\d+\]: )?'
    r'(?:\[\s*OK\s*\]|(?:Starting|Started|Listening|Finished|Reached|Created|Stopping|Stopped|Closed|Server listening)\b)')
# The parts that differ between login attempts, as in the harness.
SSHD_REPEAT = re.compile(r'=(?:0x)?[0-9a-f]+|0x[0-9a-f]+|\d+')
# The parts that differ between repeats of one kernel message.
REPEAT = re.compile(r'^\s*\[\s*\d+\.\d+\]|\b(?:sector|block) \d+')


def _trim(s):
    s = ' '.join(str(s).split())
    return s[:MAX_WIDTH]


def _free(path):
    try:
        return f'{shutil.disk_usage(path).free / 2**30:.1f} GiB'
    except Exception:
        return 'unknown'


def _evidence_errors(results):
    """One list of non-blank lines per evidence JSON that records an error."""
    blocks = []
    paths = glob.glob(os.path.join(results, '**', '*qual-evidence-*.json'), recursive=True)
    for path in sorted(paths, key=lambda p: (not os.path.basename(p).startswith('failed-build-'), p)):
        try:
            with open(path) as f:
                data = json.load(f)
            err = data.get('error')
            fail = data.get('failure') or (err.get('message') if isinstance(err, dict) else err)
        except Exception:
            continue
        if fail:
            blocks.append(_non_blank(f'{os.path.basename(path)}: {fail}'.splitlines()))
    return blocks


def _context_errors(results):
    """One list of non-blank lines per Playwright error-context.md."""
    blocks = []
    for path in sorted(glob.glob(os.path.join(results, '**', 'error-context.md'), recursive=True)):
        try:
            with open(path, errors='replace') as f:
                blocks.append(_context_lines(f.read().splitlines()))
        except Exception:
            continue
    return [b for b in blocks if b]


def _context_lines(lines):
    """The text under `# Error details`, or all but the boilerplate sections."""
    details, rest = [], []
    section, fence = '', None
    for line in lines:
        if line.startswith('```'):
            # The message is in a bare fence; a ```yaml one holds a page snapshot.
            fence = line[3:].strip() if fence is None else None
            continue
        if fence is None and line.startswith('# '):
            section = line[2:].strip()
            if section == 'Error details':
                continue
        if section == 'Error details':
            if not fence:
                details.append(line)
        elif section not in ('Instructions', 'Test info'):
            rest.append(line)
    return _non_blank(details) or _non_blank(rest)


def _guest_lines(temp, slug):
    """(error lines, all lines, sshd evidence) of the guest harness log that the justfile saves."""
    try:
        with open(os.path.join(temp, f'guest-verify-{slug}.log'), errors='replace') as f:
            raw = f.read().splitlines()
    except Exception:
        return [], [], []
    evidence = [x for x in raw if x.startswith(SSHD_EVIDENCE)]
    raw = [x for x in raw if not x.startswith(SSHD_EVIDENCE)]
    errors = [x for x in raw if 'ERROR:' in x or '::error' in x]
    errors, raw = (_non_blank(COMMAND.sub('', x) for x in lines) for lines in (errors, raw))
    # The SSH retry loop repeats one error; each repeat would cost a line.
    return list(dict.fromkeys(errors)), raw, _sshd_lines(evidence)


def _sshd_lines(lines):
    """One of each message: failures first, routine unit lines last."""
    unique = {}
    for line in lines:
        line = CONTROL.sub('', ANSI.sub('', line)).replace('##[', '# #[')
        unique.setdefault(SSHD_REPEAT.sub('', line), line)
    return _non_blank(sorted(unique.values(), key=_sshd_rank))


def _sshd_rank(line):
    """Failures, then lines that name a key or credential, the rest, routine ones.

    Within a group the journal, which holds what sshd said, goes before serial.
    """
    if SSHD_FAILURE.search(line):
        group = 0
    elif SSHD_ROUTINE.search(line):
        group = 3
    else:
        group = 1 if SSHD_MENTION.search(line) else 2
    return group, line.startswith(f'{SSHD_EVIDENCE}serial:')


def _serial_path(output):
    """The console of the last boot in a verify-guest harness --output directory.

    After the install, iso-e2e.sh --luks truncates serial.log and the encrypted
    boot's console goes to installed-serial.log instead.
    """
    live, installed = (os.path.join(output, n) for n in ('serial.log', 'installed-serial.log'))
    try:
        if os.path.getsize(live) == 0 and os.path.getsize(installed) > 0:
            return installed
    except OSError:
        pass
    return live


def _serial_lines(path):
    """(likely causes, all selected lines, last lines) of the guest serial log.

    None when the log is missing or unreadable.
    """
    causes, selected, seen = [], [], set()
    tail = collections.deque(maxlen=MAX_LINES)
    try:
        with open(path, errors='replace', newline='\n') as f:
            for line in f:
                # `##[` starts a workflow command anywhere in a line.
                line = CONTROL.sub('', ANSI.sub('', line.rstrip('\n'))).replace('##[', '# #[')
                if not line.strip():
                    continue
                tail.append(line)
                cause = not SYSTEMD_UNIT.search(line) and any(c.search(line) for c in CAUSES)
                key = REPEAT.sub('', line).strip()
                if key in seen or not (cause or CONSEQUENCES.search(line)):
                    continue
                seen.add(key)
                selected.append(line)
                if cause:
                    causes.append(line)
    except Exception:
        return None
    return tuple(_non_blank(f'serial: {x}' for x in lines) for lines in (causes, selected, tail))


def _serial_excerpt(serial, limit):
    causes, selected, tail = serial
    if not tail:
        return ['serial: log is empty'][:limit]
    if not selected:
        return tail[max(0, len(tail) - limit):]
    if len(selected) <= limit:
        return selected
    rest = [x for x in selected if x not in causes]
    return (_excerpt(causes, limit) + rest)[:limit]


def _non_blank(lines):
    return [x for x in map(_trim, lines) if x]


def _share(sizes, limit):
    """Deal `limit` lines out in turn, so that no block uses up all of them."""
    quotas = [0] * len(sizes)
    while limit > 0 and quotas != sizes:
        for i, size in enumerate(sizes):
            if quotas[i] < size and limit > 0:
                quotas[i] += 1
                limit -= 1
    return quotas


def _excerpt(block, limit):
    """The first lines and the last one, which holds the underlying error."""
    if len(block) <= limit or limit < 2:
        return block[:limit]
    return block[:limit - 1] + block[-1:]


def _error_lines(results, temp, slug, limit, serial_path=None):
    out = []
    try:
        guest_errors, guest_all, sshd = _guest_lines(temp, slug) if temp else ([], [], [])
        guest = guest_errors or guest_all[-limit:]
        serial = _serial_lines(serial_path) if serial_path else None
        serial_all = _serial_excerpt(serial, limit) if serial else []
        sources = [_evidence_errors(results), _context_errors(results), [guest, serial_all, sshd]]
        quotas = _share([sum(map(len, s)) for s in sources], limit)
        for blocks, quota in zip(sources[:2], quotas):
            for block, n in zip(blocks, _share([len(b) for b in blocks], quota)):
                out.extend(_excerpt(block, n))
        guest_quota, serial_quota, sshd_quota = _share([len(guest), len(serial_all), len(sshd)], quotas[2])
        # With no error to lead with, the end of the harness log says the most.
        out.extend(_excerpt(guest, guest_quota) if guest_errors else guest[len(guest) - guest_quota:])
        if serial:
            out.extend(_serial_excerpt(serial, serial_quota))
        out.extend(sshd[:sshd_quota])
    except Exception:
        pass
    return out


def build(args, env):
    lines = []
    failed = next((n for n, o in args.step_pairs if o == 'failure'), None)
    lines.append(f'failed step: {failed or "none reported as failure"}')
    temp = env.get('RUNNER_TEMP') or ''
    codes = []
    for p in sorted(glob.glob(os.path.join(temp, f'browser-samples-{args.slug}-*', f'build-attempt-{args.slug}-s*.json'))) if temp else []:
        try:
            with open(p) as f:
                d = json.load(f)
            codes.append(f"s{d.get('sample', '?')}={d.get('exitCode')}")
        except Exception:
            pass
    lines.append('build exitCode: ' + (', '.join(codes) if codes else 'no build-attempt file'))
    isos = []
    if temp:
        for p in sorted(glob.glob(os.path.join(temp, f'{args.slug}.iso')) + glob.glob(os.path.join(temp, f'{args.slug}-s*.iso'))
                        + glob.glob(os.path.join(temp, f'{args.slug}-roundtrip.iso'))):
            try:
                isos.append(f'{os.path.basename(p)} {os.path.getsize(p) / 2**30:.1f} GiB')
            except Exception:
                pass
    lines.append('ISO: ' + ('; '.join(isos) if isos else 'none on disk'))
    lines.append(f'free: / {_free("/")}; RUNNER_TEMP {_free(temp) if temp else "unset"}')
    serial_path = None
    # Not strict-guest: that harness keeps one log per mode and boot, under other
    # names, and a diagnostic run writes them to another directory.
    if ('verify-guest', 'failure') in args.step_pairs:
        # The harness --output directory in the justfile.
        serial_path = args.serial or _serial_path(f'luks-verify-{args.slug}')
    errs = _error_lines(args.results, temp, args.slug, MAX_LINES - len(lines) - 1, serial_path)
    lines.append('errors: ' + ('' if errs else f'none found under {args.results}'))
    lines.extend(errs)
    return [_trim(x) for x in lines][:MAX_LINES]


def main(argv=None):
    try:
        ap = argparse.ArgumentParser()
        ap.add_argument('--slug', required=True)
        ap.add_argument('--out', required=True)
        ap.add_argument('--results', default='e2e/test-results')
        ap.add_argument('--serial',
                        help='serial log to read when verify-guest failed (default: the last boot in luks-verify-<slug>/)')
        ap.add_argument('--step', action='append', default=[], metavar='NAME=OUTCOME',
                        help='step outcome in job order, repeatable')
        args = ap.parse_args(argv)
        args.step_pairs = [tuple(s.split('=', 1)) for s in args.step if '=' in s]
        lines = build(args, os.environ)
        text = '\n'.join(lines) + '\n'
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, 'w') as f:
            f.write(text)
        summ = os.environ.get('GITHUB_STEP_SUMMARY')
        if summ:
            with open(summ, 'a') as f:
                f.write(f'### Failure summary: {args.slug}\n```\n{text}```\n')
    except BaseException as e:  # never fail the job
        try:
            print(f'ci-failure-summary: {e}', file=sys.stderr)
        except Exception:
            pass
    return 0


if __name__ == '__main__':
    main()
    sys.exit(0)
