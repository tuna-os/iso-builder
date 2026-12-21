#!/usr/bin/env python3
"""Report package installs without hashes or exact versions in GitHub Actions jobs.

Jobs that hold a non-GITHUB_TOKEN secret or a write permission must install from
hashed files. Other jobs must pin exact versions.

apt is exempt from version pins in both kinds of job. It checks each archive
against signed repository metadata, and Ubuntu drops superseded versions from
its indexes, so an exact pin fails at the next update. The exemption covers only
literal package names from the configured repositories: options that override the
apt configuration or disable authentication, local paths and shell expansions
are still reported.
"""
import argparse
import re
import shlex
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
SHELL_WORD = r'''(?:"[^"]*"|'[^']*'|[^\s;&|"'])+'''
INSTALL = re.compile(
    r'(?<![\w-])(?:(?:python(?:\d(?:\.\d+)?)?\s+-m\s+pip|pip3?)'
    r'(?:\s+(?:--[A-Za-z][A-Za-z0-9-]*(?:=[^\s]+)?|-[A-Za-z]+))*\s+install|'
    r'npm\s+(?:ci|install|i)|'
    # Any option, with an optional separate (possibly quoted) value, may precede install.
    r'apt(?:-get)?\s+(?:-' + SHELL_WORD + r'\s+(?:(?!install\b|-)' + SHELL_WORD + r'\s+)?)*install|'
    r'go\s+install|cargo\s+install)\b'
)
SECRET = re.compile(r'\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]*)', re.IGNORECASE)
EXACT_VERSION = re.compile(r'v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?\Z')
APT_PACKAGE = re.compile(r'[A-Za-z0-9][A-Za-z0-9+.:_-]*(?:=[A-Za-z0-9.+:~_-]+)?\Z')
JUST_RECIPE = re.compile(r'^([A-Za-z][A-Za-z0-9_-]*)(?:\s+[^:\n]+)?:\s*(?:#.*)?$')
JUST_CALL = re.compile(r'(?<![\w-])just\s+([A-Za-z][A-Za-z0-9_-]*)\b')


def values(value):
    if isinstance(value, dict):
        for key, child in value.items():
            yield from values(key)
            yield from values(child)
    elif isinstance(value, list):
        for child in value:
            yield from values(child)
    elif isinstance(value, str):
        yield value


def has_secret(value):
    for text in values(value):
        refs = SECRET.findall(text)
        if any(name.upper() != 'GITHUB_TOKEN' for name in refs):
            return True
        if re.search(r'\$\{\{\s*secrets\s*\[', text, re.IGNORECASE):
            return True
    return False


def has_write_permission(permissions):
    if isinstance(permissions, str):
        return permissions.lower() == 'write-all'
    return isinstance(permissions, dict) and any(
        str(value).lower() == 'write' for value in permissions.values()
    )


def _arguments(command):
    command = command.replace('\\\n', ' ')
    try:
        return shlex.split(command)
    except ValueError:
        return command.split()


def _exact_npm_package(package):
    version = package.rsplit('@', 1)[-1]
    return '@' in package and bool(EXACT_VERSION.fullmatch(version))


def _apt_authentication_disabled(args):
    insecure_options = {
        '--allow-unauthenticated',
        '--allow-insecure-repositories',
    }
    for arg in args:
        option, separator, value = arg.partition('=')
        if option.lower() in insecure_options and (
            not separator or value.lower() in {'1', 'true', 'yes', 'on'}
        ):
            return True
    return False


def _apt_overrides_config(args):
    """Any -o or -c setting can replace APT's trusted keys, sources or verification."""
    return any(
        arg.partition('=')[0].lower() in {'--option', '--config-file'}
        # Short options can be clustered (-yo); -t takes the rest of its word as a value.
        or re.match(r'-[^-oct=]*[oc]', arg)
        for arg in args
    )


def _apt_packages(args):
    options_with_values = {'-t', '--target-release'}
    packages = []
    skip_next = False
    for arg in args:
        if skip_next:
            skip_next = False
        elif arg in options_with_values:
            skip_next = True
        elif not arg.startswith('-'):
            packages.append(arg)
    return packages


def _safe_install(match, command, privileged=False):
    remainder = command[match.end() - match.start():]
    args = _arguments(remainder)
    kind = match.group().strip()

    if kind.startswith(('apt ', 'apt-get ')):
        apt_args = _arguments(command)
        install_index = apt_args.index('install')
        args = apt_args[1:install_index] + apt_args[install_index + 1:]
        if _apt_authentication_disabled(args) or _apt_overrides_config(args):
            return False
        packages = _apt_packages(args)
        # No version pin is required: see the apt exemption in the module docstring.
        return bool(packages) and all(APT_PACKAGE.fullmatch(package) for package in packages)

    if privileged:
        return kind == 'npm ci' or ('pip' in kind and '--require-hashes' in args)

    if kind == 'npm ci':
        return True
    if kind in {'npm install', 'npm i'}:
        packages = [arg for arg in args if not arg.startswith('-')]
        return bool(packages) and all(_exact_npm_package(arg) for arg in packages)
    if 'pip' in kind:
        if '--require-hashes' in args:
            return True
        packages = [arg for arg in args if not arg.startswith('-')]
        return bool(packages) and all(
            re.fullmatch(r'[A-Za-z0-9_.-]+(?:\[[A-Za-z0-9_,.-]+\])?(?:===|==)[A-Za-z0-9][A-Za-z0-9.+!_-]*', arg)
            for arg in packages
        )
    if kind == 'go install':
        packages = [arg for arg in args if not arg.startswith('-')]
        return bool(packages) and all(
            arg.startswith(('./', '../')) or (
                '@' in arg and bool(EXACT_VERSION.fullmatch(arg.rsplit('@', 1)[-1]))
            )
            for arg in packages
        )
    if kind == 'cargo install':
        if '--path' in args:
            return True
        if '--git' in args and '--rev' in args:
            rev = args[args.index('--rev') + 1] if args.index('--rev') + 1 < len(args) else ''
            return bool(re.fullmatch(r'[0-9a-fA-F]{40}', rev))
        if '--version' in args:
            index = args.index('--version') + 1
            return index < len(args) and bool(EXACT_VERSION.fullmatch(args[index]))
        if any(arg.startswith('--version=') for arg in args):
            return any(EXACT_VERSION.fullmatch(arg.split('=', 1)[1]) for arg in args if arg.startswith('--version='))
        return False
    return False


def install_commands(run):
    commands = []
    for line in run.replace('\\\n', ' ').splitlines():
        start = 0
        while match := INSTALL.search(line, start):
            end_candidates = [
                i for separator in (';', '&&', '||', '|')
                if (i := line.find(separator, match.end())) >= 0
            ]
            end = min(end_candidates) if end_candidates else len(line)
            commands.append((match, line[match.start():end].strip()))
            start = end + 1
    return commands


def just_recipes():
    recipes = {}
    name = None
    body = []
    for line in (ROOT / 'justfile').read_text().splitlines():
        match = JUST_RECIPE.match(line) if line and not line[0].isspace() else None
        if match:
            if name is not None:
                recipes[name] = '\n'.join(body)
            name, body = match.group(1), []
        elif name is not None and (not line.strip() or line[0].isspace()):
            body.append(line)
        else:
            if name is not None:
                recipes[name] = '\n'.join(body)
                name, body = None, []
    if name is not None:
        recipes[name] = '\n'.join(body)
    return recipes


def invoked_just_recipes(run, recipes, seen=None):
    seen = set() if seen is None else seen
    for name in JUST_CALL.findall(run):
        if name in seen or name not in recipes:
            continue
        seen.add(name)
        body = recipes[name]
        yield body
        yield from invoked_just_recipes(body, recipes, seen)


def check_workflow(path):
    document = yaml.safe_load(path.read_text()) or {}
    workflow_permissions = document.get('permissions')
    recipes = just_recipes()
    findings = []
    for job_name, job in (document.get('jobs') or {}).items():
        protected = has_secret(document.get('env')) or has_secret(job) or has_write_permission(
            job.get('permissions', workflow_permissions)
        )
        for step in job.get('steps') or []:
            run = step.get('run')
            if not isinstance(run, str):
                continue
            scripts = (run, *invoked_just_recipes(run, recipes))
            for script in scripts:
                for match, command in install_commands(script):
                    if not _safe_install(match, command, privileged=protected):
                        findings.append(
                            f'{path.name}: job {job_name}: install without required verification: {command}'
                        )
    return findings


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        '--workflows-dir',
        type=Path,
        default=ROOT / '.github/workflows',
        help='directory containing workflow YAML files',
    )
    parser.add_argument('--workflow', type=Path, action='append', help='check only this workflow (repeatable)')
    parser.add_argument('--report-only', action='store_true', help='report findings but exit successfully')
    args = parser.parse_args(argv)
    paths = args.workflow or sorted(args.workflows_dir.glob('*.yml'))
    findings = [finding for path in paths for finding in check_workflow(path)]
    if findings:
        print('\n'.join(f'FLAG: {finding}' for finding in findings))
    else:
        print(f'No unpinned installs found across {len(paths)} workflow(s).')
    return 0 if args.report_only or not findings else 1


if __name__ == '__main__':
    sys.exit(main())
