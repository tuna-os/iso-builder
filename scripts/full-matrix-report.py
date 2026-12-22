#!/usr/bin/env python3
"""One dated result table per full-matrix sweep (#126).

`cell` writes one full-matrix cell's outcomes as JSON. `report` joins those
files with the planned edition list into a Markdown table and a merged JSON.
A planned cell without a readable result stays in the table as `no result`.

Only the LUKS reference cells install with encryption and reboot. The other
cells boot the live medium, so that column reads `not measured` for them.

With `--catalog`, the report adds each edition's qualification in the catalog
snapshot. The browser app refuses to build an edition the catalog does not
qualify, so such a failed build reads `gated`, not `fail`.
Run with `python3 -I`; standard library only.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import json
from pathlib import Path
import sys

# GitHub step outcomes; an empty one means the step was never reached.
OUTCOMES = {'success': 'pass', 'failure': 'fail', 'cancelled': 'cancelled', 'skipped': 'not run', '': 'not run'}
COLUMNS = (('browser_build', 'Browser build'), ('live_boot', 'Live boot'),
           ('walkthrough', 'Installer walkthrough (advisory)'),
           ('encrypted_install_reboot', 'Encrypted install and reboot'))
NO_REASON = 'no reason given'
CATALOG_COLUMN = ('catalog_qualification', 'Catalog qualification')


def now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def read_walkthrough(harness_output):
    """Outcome of the installer walkthrough, or None if it left no summary."""
    found = sorted(harness_output.rglob('walkthrough-*.json'))
    if not found:
        return None
    try:
        summary = json.loads(found[0].read_text())
        failures = int(summary['failures'])
        screens = [name for name, seen in summary['screens'].items() if seen]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {'outcome': 'unreadable'}
    return {'outcome': 'fail' if failures else 'pass', 'failures': failures, 'screens_reached': screens}


def cell(args):
    qualify = args.qualify == 'true'
    write(args.out, json.dumps({
        'slug': args.slug, 'ref': args.ref, 'base': args.base, 'qualify': qualify,
        'guest_mode': 'published' if qualify else 'luks',
        'browser_build': args.browser_build, 'verify_guest': args.verify_guest,
        'job_status': args.job_status, 'walkthrough': read_walkthrough(args.harness_output),
        'run_id': args.run_id, 'attempt': args.attempt, 'sha': args.sha, 'date_utc': now(),
    }, indent=2) + '\n')


def load_cells(directory):
    """Newest attempt per slug; an unreadable file counts as a missing result."""
    cells = {}
    for path in sorted(directory.rglob('*.json')):
        try:
            data = json.loads(path.read_text())
            slug, attempt = data['slug'], int(data['attempt'])
        except (OSError, ValueError, KeyError, TypeError) as error:
            print(f'::warning::ignoring unreadable cell result {path}: {error}', file=sys.stderr)
            continue
        if slug not in cells or attempt > cells[slug]['attempt']:
            cells[slug] = data
    return cells


def columns(edition, result):
    """The four table values of one planned edition."""
    qualify = edition.get('qualify') is True
    if result is None:
        return ['no result'] * 3 + ['not measured' if qualify else 'no result']
    build = OUTCOMES.get(result['browser_build'], 'unknown')
    guest = OUTCOMES.get(result['verify_guest'], 'unknown')
    if not qualify:
        # One step covers live boot, install and reboot, so only a pass or a
        # step that never ran says anything about the live boot alone.
        return [build, guest if guest in ('pass', 'not run') else 'unknown', 'not run', guest]
    summary = result.get('walkthrough')
    if summary is None:
        walk = 'not run' if guest == 'not run' else 'no summary'
    elif summary['outcome'] == 'unreadable':
        walk = 'unreadable'
    else:
        failed = f"{summary['failures']} failed, " if summary['failures'] else ''
        walk = f"{summary['outcome']} ({failed}reached: {', '.join(summary['screens_reached']) or 'none'})"
    return [build, guest, walk, 'not measured']


def load_catalog(path):
    """Qualification record per targetKey (`<ref>:<platform>`)."""
    return {target['targetKey']: target['qualification'] for target in json.loads(path.read_text())['targets']}


def catalog_fields(qualification):
    """The catalog's own, older evidence; None means that the catalog does not list the edition."""
    status, reason, date = ((qualification or {}).get(key) for key in ('status', 'reason', 'qualifiedAt'))
    if qualification is None:
        text = 'not in catalog'
    else:
        text = f"{status} ({(date or 'no date')[:10] if status == 'qualified' else reason or NO_REASON})"
    return {'catalog_qualification': text, 'catalog_status': status, 'catalog_reason': reason,
            'catalog_qualified_at': date}


def section(title, items):
    return ['', f'## {title}', '', *(f'- {item}' for item in items or ['none'])]


def report(args):
    plan = json.loads(args.plan.read_text())
    cells = load_cells(args.cells)
    catalog = None if args.catalog is None else load_catalog(args.catalog)
    shown = COLUMNS if catalog is None else (*COLUMNS, CATALOG_COLUMN)
    date = now()
    editions = []
    for edition in plan:
        result = cells.get(edition['slug'])
        values = columns(edition, result)
        editions.append({'slug': edition['slug'], 'ref': edition['ref'], 'base': edition.get('base'),
                         'qualify': edition.get('qualify') is True,
                         **{key: value for (key, _), value in zip(COLUMNS, values)}, 'result': result})
        if catalog is not None:
            fields = catalog_fields(catalog.get(f"{edition['ref']}:{edition['platform']}"))
            editions[-1].update(fields)
            # A diagnostic dispatch overrides the gate, so its failures are real ones.
            if (values[0] == 'fail' and fields['catalog_status'] not in (None, 'qualified')
                    and args.diagnostic_unqualified != 'true'):
                editions[-1]['browser_build'] = 'gated'
    lines = ['# Full-matrix result', '', f'- Date (UTC): {date}', f'- Run: {args.run_id}', f'- Commit: {args.sha}',
             f'- Planned editions: {len(editions)}']
    totals = {}
    for key, title in shown:
        # The detail in parentheses is not part of the verdict.
        count = Counter(e[key].split(' (')[0] for e in editions)
        totals[key] = dict(count)
        lines.append(f"- {title}: " + ', '.join(f'{n} {verdict}' for verdict, n in sorted(
            count.items(), key=lambda item: (item[0] != 'pass', item[0] != 'fail', item[0]))))
    # A cell can be red although both reported steps passed (evidence checks, uploads).
    other = [e['slug'] for e in editions if e['result'] and e['result']['job_status'] != 'success'
             and e['result']['browser_build'] == e['result']['verify_guest'] == 'success']
    if other:
        lines.append('- Failed in another step: ' + ', '.join(f'`{slug}`' for slug in other))
    merged = {}
    if catalog is not None:
        gated = [e for e in editions if e['browser_build'] == 'gated']
        # Every other red cell, so that none is missing from both lists.
        new = [e for e in editions if e['browser_build'] != 'gated'
               and e['result'] and e['result']['job_status'] != 'success']
        merged = {'gated': [e['slug'] for e in gated], 'failed_although_qualified': [e['slug'] for e in new]}
        lines += section('Gated by the catalog (expected, needs a qualification receipt)',
                         [f"`{e['slug']}`: {e['catalog_reason'] or NO_REASON}" for e in gated])
        lines += section('Failed although qualified (new findings)',
                         [f"`{e['slug']}`: job {e['result']['job_status'] or 'status unknown'}"
                          + ('' if e['catalog_status'] in (None, 'qualified') else f", {e['catalog_qualification']}")
                          for e in new])
        lines += ['', '## Results', '',
                  '`gated`: the browser build failed and the catalog does not qualify the edition, so the app is '
                  'expected to refuse it. `Catalog qualification` is separate, older evidence with its own date; this '
                  'sweep did not produce it. The second list also covers the reference editions, which are not in the '
                  'catalog, and any other red cell that is not `gated`, for example in a diagnostic run, which '
                  'overrides the gate. The entry of an edition that is not qualified names its catalog status. '
                  '`job cancelled` there means that the cell was stopped, not that it failed.']
    lines += ['', '`Live boot` is the outcome of the whole guest step, so a failure can also be a setup error or a '
              'timeout. `not measured`: this sweep does not test an encrypted install for that edition.', '',
              '| Edition | ' + ' | '.join(title for _, title in shown) + ' |', '|---' * (len(shown) + 1) + '|']
    lines += [f"| `{e['ref']}` | " + ' | '.join(e[key] for key, _ in shown) + ' |' for e in editions]
    write(args.markdown, '\n'.join(lines) + '\n')
    write(args.json, json.dumps({'date_utc': date, 'run_id': args.run_id, 'sha': args.sha, 'totals': totals,
                                 **merged, 'editions': editions}, indent=2) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(required=True)
    p = commands.add_parser('cell', help='write one cell result')
    for name in ('slug', 'ref', 'base', 'run-id', 'sha'):
        p.add_argument(f'--{name}', required=True)
    p.add_argument('--qualify', required=True, choices=('true', 'false'))
    for name in ('browser-build', 'verify-guest', 'job-status'):
        p.add_argument(f'--{name}', default='')
    p.add_argument('--attempt', required=True, type=int)
    p.add_argument('--harness-output', required=True, type=Path)
    p.add_argument('--out', required=True, type=Path)
    p.set_defaults(func=cell)
    p = commands.add_parser('report', help='write the table and the merged JSON')
    for name in ('plan', 'cells', 'markdown', 'json'):
        p.add_argument(f'--{name}', required=True, type=Path)
    for name in ('run-id', 'sha'):
        p.add_argument(f'--{name}', required=True)
    p.add_argument('--catalog', type=Path, help='catalog snapshot, to tell gated editions from failed ones')
    p.add_argument('--diagnostic-unqualified', default='', help='"true" if the run overrode the catalog gate')
    p.set_defaults(func=report)
    args = parser.parse_args()
    args.func(args)


if __name__ == '__main__':
    main()
