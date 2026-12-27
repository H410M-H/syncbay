# Migration importers

`src/lib/migration/importers.ts` turns an export from another platform into a
normalized **plan preview**: services (image or build, container ports, env
keys, dependencies, volumes), detected databases, and warnings about anything
that will not carry over cleanly.

It is a parser only. It does **not** create services or databases, copy data,
move traffic, or change billing. Applying a plan is a separate, explicit step.

## Supported inputs

| Input | Entry point | Notes |
| --- | --- | --- |
| `.env` text | `parseEnvText` | Comments, `export `, quotes, multi-line double-quoted values. `PORT` becomes the service port. |
| Docker Compose | `parseDockerCompose` | YAML subset: `services` with `image`/`build`, `ports`/`expose`, `environment` (list or map), `depends_on` (list or map), `volumes`, `command`. |
| Railway JSON | `parsePlatformExport` | Project/service shapes incl. GraphQL-style `edges`/`node`, `source`, `variables`; also `railway.json`. |
| Render JSON | `parsePlatformExport` | Blueprint/API shapes: `services` with `envVars`, `databases`, disks, cron. |
| Heroku JSON | `parsePlatformExport` | `app.json` (`formation`, `addons`, `env` specs) and flat config-vars maps. |
| Generic JSON | `parsePlatformExport` | Flat `KEY=value` map, `[{key, value}]` list, or `{services: [...]}`. |
| Any of the above | `parseMigrationInput` | Auto-detects; an optional hint (`"railway"`, …) overrides detection. |

Database detection covers Postgres, Redis, Valkey, and MySQL/MariaDB — from
Compose/platform images, Render `databases`, Heroku addons, and
connection-string env values (`DATABASE_URL`, `REDIS_URL`, …). A detected
database also stays in the service list when it came from a service, so
nothing is silently dropped.

## Secret handling

- Env values are kept in the returned plan, because an apply step needs them.
  Treat a raw plan as secret-bearing: **never log it or render it directly**.
- `redactPlanForDisplay(plan)` returns a copy with every non-empty env value
  replaced by `[redacted]`; use that for previews and logs.
- Warnings and error messages never contain env values or connection strings.
  Invalid lines are reported by line number only.
- Variables whose names look like secrets are counted in a warning. Rotate
  anything that was shared in plain text during the move.

## Honest limits

- **Preview only.** No provisioning, no data migration, no DNS/traffic cutover.
  Database and volume contents need a separate dump/restore or replication plan;
  the warnings say so when they are detected.
- **Compose YAML subset.** Anchors, aliases, and merge keys (`<<`) are reported
  in warnings, not resolved. Variable interpolation (`${...}`) is left as-is,
  not resolved against a shell or `.env` file. `env_file` is not read. Host
  port mappings, custom networks, profiles, `deploy.replicas`, build args and
  build secrets are not carried into the plan. Unsupported keys such as
  `privileged` or `network_mode` are dropped with a warning.
- **Platform exports vary.** Railway/Render/Heroku shapes are read defensively
  and unknown keys are ignored, so a new export field will be missing from the
  plan rather than guessed. Vars wired to another service/database or generated
  on the source platform (Render `fromDatabase`/`generateValue`) arrive empty
  and must be reconnected. Addons without an equivalent are named in warnings.
- **Size cap.** Imports over 256 KiB are rejected.
- Instance counts above 1, cron schedules, persistent disks, and bind mounts
  are flagged in warnings; they are not applied automatically.

## Verification

```bash
npm run test:migration
```

`tests/verify-migration-importers.ts` is pure: no database, network, or
provisioning. It covers each input shape plus the redaction contract.
