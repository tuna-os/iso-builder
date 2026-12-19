# Auto-QA tuning policy

`.github/auto-qa-tuning.json` is the Auto-QA policy for ACMM
`acmm:auto-qa-tuning`. `scripts/auto-qa-tuner.mjs` reads that policy and
recent gate outcomes, then proposes threshold changes. The script is
proposal-only: no workflow runs it, and it never changes CI settings by
itself. A maintainer runs it and reviews the report before any change.

## Gates

The policy tracks the three required checks and the other quality gates:

- `qualification-contract`, `native-linux`, and `wasm` in `ci.yml`
- `e2e` in `ci.yml`
- `actions-security` in `actions-security.yml`
- `prose` in `ste.yml`

Each gate has an `alert_threshold`, a `min_threshold`, and a
`max_threshold`. The threshold is the maximum failure rate for that gate.
It can only move down, toward the observed rate. It can never move above
`alert_threshold`.

## Observations

Observations are a JSON object keyed by gate name:

```json
{
  "wasm": { "runs": 42, "failures": 1 }
}
```

Count runs on `main` in the last `window_days` days. Count a run as a failure
when its job conclusion is `failure`, `timed_out`, or `cancelled`. Do not count
pull request runs, reruns, or skipped jobs. This rule keeps untrusted or
incomplete runs out of the policy.

## Tuning rules

`min_sample_runs` is the minimum number of runs before the tuner proposes a
change. With fewer runs, the gate keeps its current threshold.

When the failure rate is above the threshold, the tuner reports a breach and
holds the threshold. It never makes the threshold looser.

There must be enough runs. When the failure rate is below the threshold, the
tuner proposes one `step` of movement. It adds one step of headroom to the
observed rate. The result stays inside `min_threshold` and `max_threshold`.
The tuner moves the threshold at most one step in one run.

## Run it

```sh
node scripts/auto-qa-tuner.mjs \
  --config .github/auto-qa-tuning.json \
  --observations /tmp/observations.json \
  --report /tmp/auto-qa-report.md
```

Exit code 0 means all gates are steady. Exit code 1 means a breach or a
threshold change needs review. Exit code 2 means a usage or input error.

Review the report. To write the proposed thresholds back to the policy, run
the same command with `--apply`.

## Tests

```sh
node --test tests/auto-qa-tuner.test.cjs
python3 -m pytest -q tests/test_auto_qa_tuning.py
```

Both run in the `qualification-contract` check (the node tests run as `node --test tests/*.test.cjs`) and in `just check`. They verify the policy, the tuner, and the rule that no workflow consumes them.