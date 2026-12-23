# Runbook — deploying and rolling back iso.tunaos.org

This repository does not deploy. Production deploys of both surfaces come only
from [`iso-builder-ci.yml`](https://github.com/tuna-os/escape-hatch/blob/main/.github/workflows/iso-builder-ci.yml)
in tuna-os/escape-hatch, which holds the builder under `iso-builder/`.

| Surface | Worker name |
| --- | --- |
| `iso.tunaos.org` | `tunaos-iso-builder` |
| `relay.tunaos.org` | `ghcr-shim` |

To detect a bad deploy, verify a deploy or roll back, follow the
[Escape Hatch runbook](https://github.com/tuna-os/escape-hatch/blob/main/iso-builder/runbooks/deploy-and-rollback.md).
It also holds the "Known gaps" that comments in `worker/cors-shim.js` name.

Do not do these from this repository:

- Do not run a wrangler deploy from `app/` or `worker/`.
- Do not re-run the `deploy` job of an old CI run. The job is gone from `main`,
  but a re-run uses the workflow of its own commit and still deploys.

Each one puts an older app and relay into production. That restores targets
that Escape Hatch removed, and drops organizations such as `razorfinos-org`
from the relay allowlist.
