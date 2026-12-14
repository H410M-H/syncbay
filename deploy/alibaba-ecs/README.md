# Legacy runner host deployment (rollback only)

This Compose kit was used for the previous single-host runner deployment. **Do not use it for new production capacity.** The target deployment is AWS ECS on dedicated EC2 capacity; see [`deploy/aws/runner/README.md`](../aws/runner/README.md).

Keep this directory intact while the current runner host remains a rollback target. It uses a privileged Docker socket and host networking, so treat the machine as a dedicated runner, restrict inbound access, and do not reuse it for unrelated workloads.

If an operator needs to keep the existing host available during the migration, the original files remain here:

- `docker-compose.yml` — legacy runner, Caddy and updater services.
- `setup.sh` — legacy host setup helper.
- `Caddyfile` — legacy TLS reverse proxy.

Do not delete the old host, its runner state or its tunnel until the AWS runner has passed staging acceptance, database/volume restore rehearsal, production canary and the rollback soak period. After retirement, remove this legacy directory in a separate cleanup.
