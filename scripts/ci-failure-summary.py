#!/usr/bin/env python3
"""Short failure summary for a failed qualification job (#447).

Run with `python3 -I`. Writes at most 12 lines to --out and appends them to
$GITHUB_STEP_SUMMARY. Never fails: every error is swallowed and the exit is 0.
"""
import argparse
import glob
import json
import os
import shutil
import sys

MAX_LINES = 12
MAX_WIDTH = 200


def _trim(s):
    s = ' '.join(str(s).split())
    return s[:MAX_WIDTH]


def _free(path):
    try:
        return f'{shutil.disk_usage(path).free / 2**30:.1f} GiB'
    except Exception:
        return 'unknown'


def _error_lines(results, limit):
    out = []
    try:
        for md in sorted(glob.glob(os.path.join(results, '**', 'error-context.md'), recursive=True)):
            with open(md, errors='replace') as f:
                for line in f:
                    if line.strip():
                        out.append(_trim(line))
                        if len(out) >= limit:
                            return out
        for js in sorted(glob.glob(os.path.join(results, '**', '*qual-evidence-*.json'), recursive=True)):
            try:
                with open(js) as f:
                    data = json.load(f)
                fail = None
                if isinstance(data, dict):
                    err = data.get('error')
                    fail = data.get('failure') or (err.get('message') if isinstance(err, dict) else err)
            except Exception:
                continue
            if fail:
                out.append(_trim(f'{os.path.basename(js)}: {fail}'))
                if len(out) >= limit:
                    return out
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
    errs = _error_lines(args.results, MAX_LINES - len(lines) - 1)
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
