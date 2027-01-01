# Syncbay CLI

`syncbay` (v0.2.0) — token-authenticated (`SYNCBAY_API_TOKEN`, `--url` for
non-production). Add `--json` to any read/write command for scripting.

| Command | Scope | Notes |
|---|---|---|
| `init [--github-actions]` | — | starter `syncbay.json` |
| `manifest validate` | — | local manifest check |
| `whoami` / `status` / `projects` | read | workspace + projects |
| `services --project <id>` | read | services, latest deploy, domains |
| `deployments --service <id>` | read | recent deployments |
| `logs <deploymentId>` | read | SSE log stream |
| `deploy --service <id>` | DEPLOY_ONLY | trigger deploy |
| `deploy --tarball app.tar.gz --service <id> --commit <sha>` | FULL_ACCESS | presigned upload + deploy; artifact retained for rollback |
| `rollback <deploymentId> [--instant]` | DEPLOY_ONLY / FULL_ACCESS | redeploy, or instant edge shift (OWNER/ADMIN token) |
| `env list --service <id>` | read | names only, never values |
| `env set KEY=value --service <id>` | FULL_ACCESS | prefer `SYNCBAY_ENV_VALUE` to keep value out of shell history |
| `env unset KEY --service <id>` | FULL_ACCESS | |
| `domains list/add/verify/remove --service <id>` | read / FULL_ACCESS | custom domains + `*.syncbay.app` aliases |
| `db list` | read | managed databases |
| `version` | — | |

Dashboard parity gaps remaining: service create/restart/scaling, buckets,
volumes, billing, terminal — dashboard/tRPC only for now.
