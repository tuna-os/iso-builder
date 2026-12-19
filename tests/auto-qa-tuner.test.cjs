const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TUNER = path.join(ROOT, 'scripts', 'auto-qa-tuner.mjs');
const CONFIG = path.join(ROOT, '.github', 'auto-qa-tuning.json');

let tuner;
test.before(async () => {
  tuner = await import(TUNER);
});

function gate(overrides = {}) {
  return {
    name: 'example',
    workflow: '.github/workflows/ci.yml',
    job: 'e2e',
    alert_threshold: 0.2,
    min_threshold: 0.05,
    max_threshold: 0.5,
    ...overrides,
  };
}

function config(gates = [gate()]) {
  return { version: 1, mode: 'proposal-only', window_days: 30, min_sample_runs: 5, step: 0.05, gates };
}

function runCli({ cfg, obs, extra = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-auto-qa-'));
  const cfgPath = path.join(dir, 'tuning.json');
  const obsPath = path.join(dir, 'observations.json');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  fs.writeFileSync(obsPath, JSON.stringify(obs));
  const proc = spawnSync(process.execPath, [TUNER, '--config', cfgPath, '--observations', obsPath, ...extra], {
    encoding: 'utf8',
  });
  return { proc, cfgPath };
}

test('tuneGate tightens one step when the gate is comfortably healthy', () => {
  const out = tuner.tuneGate(gate(), { runs: 20, failures: 0 }, { minSampleRuns: 5, step: 0.05 });
  assert.equal(out.status, 'tighten');
  assert.equal(out.proposed, 0.15);
  assert.equal(out.rate, 0);
});

test('tuneGate never tightens by more than one step per run', () => {
  const out = tuner.tuneGate(gate({ alert_threshold: 0.5 }), { runs: 100, failures: 0 }, { minSampleRuns: 5, step: 0.05 });
  assert.equal(out.status, 'tighten');
  assert.equal(out.proposed, 0.45);
});

test('tuneGate is steady when the observed rate sits at the threshold headroom', () => {
  const out = tuner.tuneGate(gate(), { runs: 20, failures: 3 }, { minSampleRuns: 5, step: 0.05 });
  assert.equal(out.rate, 0.15);
  assert.equal(out.status, 'steady');
  assert.equal(out.proposed, 0.2);
});

test('tuneGate holds the threshold and reports a breach when the rate exceeds it', () => {
  const out = tuner.tuneGate(gate(), { runs: 10, failures: 5 }, { minSampleRuns: 5, step: 0.05 });
  assert.equal(out.status, 'breach');
  assert.equal(out.proposed, 0.2);
});

test('tuneGate treats a rate exactly at the threshold as steady', () => {
  const out = tuner.tuneGate(gate(), { runs: 10, failures: 2 }, { minSampleRuns: 5, step: 0.05 });
  assert.equal(out.status, 'steady');
  assert.equal(out.proposed, 0.2);
});

test('tuneGate never loosens the threshold', () => {
  for (const failures of [0, 1, 2]) {
    const out = tuner.tuneGate(gate(), { runs: 10, failures }, { minSampleRuns: 5, step: 0.05 });
    assert.ok(out.proposed <= 0.2, `${failures} failures proposed ${out.proposed}`);
  }
});

test('tuneGate never tightens below min_threshold', () => {
  const g = gate({ alert_threshold: 0.06, min_threshold: 0.05 });
  const out = tuner.tuneGate(g, { runs: 20, failures: 0 }, { minSampleRuns: 5, step: 0.05 });
  assert.equal(out.status, 'tighten');
  assert.equal(out.proposed, 0.05);
  const again = tuner.tuneGate({ ...g, alert_threshold: out.proposed }, { runs: 20, failures: 0 }, { minSampleRuns: 5, step: 0.05 });
  assert.equal(again.status, 'steady');
  assert.equal(again.proposed, 0.05);
});

test('tuneGate reports insufficient-data below the sample minimum', () => {
  const out = tuner.tuneGate(gate(), { runs: 4, failures: 4 }, { minSampleRuns: 5, step: 0.05 });
  assert.equal(out.status, 'insufficient-data');
  assert.equal(out.proposed, 0.2);
});

test('tuneGate treats a missing observation as zero runs', () => {
  const out = tuner.tuneGate(gate(), undefined, { minSampleRuns: 5, step: 0.05 });
  assert.equal(out.status, 'insufficient-data');
  assert.equal(out.rate, 0);
});

test('tune ignores observations for gates the config no longer tracks', () => {
  const result = tuner.tune(config(), { example: { runs: 10, failures: 0 }, retired: { runs: 10, failures: 10 } });
  assert.equal(result.gates.length, 1);
});

test('tune flags needsAttention on breach or tighten only', () => {
  assert.equal(tuner.tune(config(), { example: { runs: 10, failures: 5 } }).needsAttention, true);
  assert.equal(tuner.tune(config(), { example: { runs: 10, failures: 0 } }).needsAttention, true);
  assert.equal(tuner.tune(config(), { example: { runs: 2, failures: 0 } }).needsAttention, false);
});

test('validateConfig rejects inverted bounds and duplicate gates', () => {
  assert.throws(
    () => tuner.validateConfig(config([gate({ alert_threshold: 0.6, max_threshold: 0.5 })])),
    /min_threshold <= alert_threshold <= max_threshold/,
  );
  assert.throws(() => tuner.validateConfig(config([gate(), gate()])), /duplicate gate name/);
});

test('validateConfig rejects a malformed optional job name', () => {
  assert.throws(() => tuner.validateConfig(config([gate({ job: '' })])), /job must be a non-empty string/);
});

test('tune rejects observations where failures exceed runs', () => {
  assert.throws(() => tuner.tune(config(), { example: { runs: 1, failures: 2 } }), /cannot exceed runs/);
});

test('tune rejects non-object observations', () => {
  assert.throws(() => tuner.tune(config(), []), /must be a JSON object/);
});

test('formatReport renders a markdown table with one row per gate', () => {
  const result = tuner.tune(config([gate(), gate({ name: 'other' })]), {
    example: { runs: 10, failures: 0 },
    other: { runs: 1, failures: 0 },
  });
  const report = tuner.formatReport(result, config());
  assert.match(report, /mode: proposal-only/);
  assert.match(report, /\| example \| 10 \| 0 \| 0\.00 \| 0\.20 \| 0\.15 \| tighten \|/);
  assert.match(report, /\| other \| 1 \| 0 .*\| insufficient-data \|/);
});

test('the committed config is valid and proposal-only', () => {
  const cfg = tuner.loadJson(CONFIG);
  assert.equal(cfg.mode, 'proposal-only');
  tuner.validateConfig(cfg);
  for (const g of cfg.gates) {
    assert.equal(g.alert_threshold <= g.max_threshold, true);
    assert.equal(g.alert_threshold >= g.min_threshold, true);
  }
});

test('CLI exits steady with no changes when all gates are quiet', () => {
  const { proc } = runCli({ cfg: config(), obs: { example: { runs: 2, failures: 0 } } });
  assert.equal(proc.status, tuner.EXIT_STEADY);
  assert.match(proc.stdout, /no tuning change proposed/);
});

test('CLI exits attention and --apply rewrites thresholds in place', () => {
  const { proc, cfgPath } = runCli({
    cfg: config(),
    obs: { example: { runs: 20, failures: 0 } },
    extra: ['--apply'],
  });
  assert.equal(proc.status, tuner.EXIT_ATTENTION);
  const updated = tuner.loadJson(cfgPath);
  assert.equal(updated.gates[0].alert_threshold, 0.15);
  assert.match(proc.stdout, /updated example: 0\.20 -> 0\.15/);
  assert.doesNotThrow(() => tuner.validateConfig(updated));
});

test('CLI exits error on missing input files', () => {
  const proc = spawnSync(
    process.execPath,
    [TUNER, '--config', '/nonexistent/a.json', '--observations', '/nonexistent/b.json'],
    { encoding: 'utf8' },
  );
  assert.equal(proc.status, tuner.EXIT_ERROR);
  assert.match(proc.stderr, /cannot read JSON/);
});

test('CLI exits error on unknown flags', () => {
  const proc = spawnSync(process.execPath, [TUNER, '--frobnicate'], { encoding: 'utf8' });
  assert.equal(proc.status, tuner.EXIT_ERROR);
});

test('CLI writes a --report file matching stdout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-auto-qa-'));
  const reportPath = path.join(dir, 'report.md');
  const { proc } = runCli({ cfg: config(), obs: { example: { runs: 10, failures: 5 } }, extra: ['--report', reportPath] });
  assert.equal(proc.status, tuner.EXIT_ATTENTION);
  assert.equal(fs.readFileSync(reportPath, 'utf8'), proc.stdout);
});

test('CLI can tune the committed config from an observation file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-auto-qa-'));
  const obsPath = path.join(dir, 'observations.json');
  const cfg = tuner.loadJson(CONFIG);
  fs.writeFileSync(obsPath, JSON.stringify(Object.fromEntries(cfg.gates.map((g) => [g.name, { runs: 2, failures: 0 }]))));
  const proc = spawnSync(
    process.execPath,
    [TUNER, '--config', CONFIG, '--observations', obsPath],
    { encoding: 'utf8' },
  );
  assert.equal(proc.status, tuner.EXIT_STEADY);
  assert.match(proc.stdout, /insufficient-data/);
});
