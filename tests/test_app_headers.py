"""Response headers and CSP hygiene for iso.tunaos.org (app/public).

The app is served by Cloudflare Workers static assets, which take response
headers from app/public/_headers:
- Global security hardening headers (`/*`): CSP without script `'unsafe-inline'`,
  anti-clickjacking (`frame-ancestors 'none'`, `X-Frame-Options: DENY`),
  `X-Content-Type-Options: nosniff`, and `Referrer-Policy`.
- Cross-origin metadata reads from tunaos.org for `/downloads.json` and
  `/catalog-snapshot.json`.
"""
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).parents[1]
PUBLIC = ROOT / 'app' / 'public'


def header_rules():
    """{path: {header: value}} from _headers: an unindented path line, then
    indented `Name: value` lines."""
    rules, current = {}, None
    for line in (PUBLIC / '_headers').read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        if line[0].isspace():
            assert current, f'header line before any path: {line!r}'
            name, _, value = line.strip().partition(':')
            rules[current][name.strip()] = value.strip()
        else:
            current = line.strip()
            rules.setdefault(current, {})
    return rules


def parse_csp(csp_value):
    directives = {}
    for part in csp_value.split(';'):
        tokens = part.strip().split()
        if not tokens:
            continue
        directives[tokens[0].lower()] = tokens[1:]
    return directives


def test_public_json_is_readable_from_any_origin():
    rules = header_rules()
    for path in ('/downloads.json', '/catalog-snapshot.json'):
        assert rules.get(path, {}).get('Access-Control-Allow-Origin') == '*', path


def test_cors_rules_name_files_the_app_serves():
    # downloads.json is generated at deploy time (scripts/generate-downloads.py).
    for path in header_rules():
        if path == '/*':
            continue
        name = path.lstrip('/')
        assert name == 'downloads.json' or (PUBLIC / name).is_file(), path


def test_security_hardening_headers_on_all_paths():
    headers = header_rules().get('/*', {})
    assert headers.get('X-Content-Type-Options') == 'nosniff'
    assert headers.get('X-Frame-Options') == 'DENY'
    assert headers.get('Referrer-Policy') == 'strict-origin-when-cross-origin'

    csp = headers.get('Content-Security-Policy', '')
    assert csp, 'Content-Security-Policy must be set on /*'
    directives = parse_csp(csp)

    assert directives.get('default-src') == ["'self'"]
    script_src = directives.get('script-src', [])
    assert "'self'" in script_src
    assert "'wasm-unsafe-eval'" in script_src
    assert "'unsafe-inline'" not in script_src
    assert "'unsafe-eval'" not in script_src
    assert '*' not in script_src

    assert directives.get('object-src') == ["'none'"]
    assert directives.get('base-uri') == ["'none'"]
    assert directives.get('frame-ancestors') == ["'none'"]
    assert directives.get('connect-src') == ['*']
    assert set(directives.get('img-src', [])) >= {"'self'", 'data:', 'https:'}
    assert set(directives.get('style-src', [])) >= {"'self'", "'unsafe-inline'"}


class _HtmlInspector(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts = []
        self.inline_handlers = []
        self.javascript_urls = []
        self._in_script = False
        self._script_text = []

    def handle_starttag(self, tag, attrs):
        attr_map = dict(attrs)
        for name, value in attrs:
            if name.lower().startswith('on'):
                self.inline_handlers.append((tag, name))
            if value and value.strip().lower().startswith('javascript:'):
                self.javascript_urls.append((tag, name))
        if tag.lower() == 'script':
            self._in_script = True
            self._script_text = []
            self.scripts.append({'src': attr_map.get('src'), 'body': ''})

    def handle_data(self, data):
        if self._in_script:
            self._script_text.append(data)

    def handle_endtag(self, tag):
        if tag.lower() == 'script' and self._in_script:
            self.scripts[-1]['body'] = ''.join(self._script_text)
            self._in_script = False


def test_index_html_complies_with_strict_script_csp():
    inspector = _HtmlInspector()
    inspector.feed((PUBLIC / 'index.html').read_text())

    assert not inspector.inline_handlers, f'inline event handlers found: {inspector.inline_handlers}'
    assert not inspector.javascript_urls, f'javascript: URLs found: {inspector.javascript_urls}'
    assert inspector.scripts, 'expected script tags in index.html'
    for script in inspector.scripts:
        assert script['src'], 'inline <script> without src breaks CSP script-src self'
        assert not script['body'].strip(), f'script tag {script["src"]!r} must not have inline body'
        assert not script['src'].startswith(('http://', 'https://', '//')), script['src']
        if script['src'] != 'wasm_exec.js':
            assert (PUBLIC / script['src']).is_file(), f'missing local script {script["src"]}'
