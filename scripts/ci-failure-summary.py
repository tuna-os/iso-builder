#!/usr/bin/env python3
"""Short failure summary for a failed qualification job (#447).

Run with `python3 -I`. Writes at most 12 lines to --out and appends them to
$GITHUB_STEP_SUMMARY. Never fails: every error is swallowed and the exit is 0.
"""
import argparse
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
    """(error lines, all lines) of the guest harness log that the justfile saves."""
    try:
        with open(os.path.join(temp, f'guest-verify-{slug}.log'), errors='replace') as f:
            raw = f.read().splitlines()
    except Exception:
        return [], []
    errors = [x for x in raw if 'ERROR:' in x or '::error' in x]
    return tuple(_non_blank(COMMAND.sub('', x) for x in lines) for lines in (errors, raw))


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


def _error_lines(results, temp, slug, limit):
    out = []
    try:
        guest_errors, guest_all = _guest_lines(temp, slug) if temp else ([], [])
        guest = guest_errors or guest_all[-limit:]
        sources = [_evidence_errors(results), _context_errors(results), [guest]]
        quotas = _share([sum(map(len, s)) for s in sources], limit)
        if not guest_errors:
            # No error to lead with: the end of the log says the most.
            sources[2] = [guest[len(guest) - quotas[2]:]]
        for blocks, quota in zip(sources, quotas):
            for block, n in zip(blocks, _share([len(b) for b in blocks], quota)):
                out.extend(_excerpt(block, n))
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
    errs = _error_lines(args.results, temp, args.slug, MAX_LINES - len(lines) - 1)
    lines.append('errors: ' + ('' if errs else f'none found under {args.results}'))
    lines.extend(errs)
    return [_trim(x) for x in lines][:MAX_LINES]


def main(argv=None):
    try:
        ap = argparse.ArgumentParser()
        ap.add_argument('--slug', required=True)
        ap.add_argument('--out', required=True)
        ap.add_argument('--results', default='e2e/test-results')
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
