/**
 * Runner release version, reported on `/health`. Bump it with every runner change the control
 * plane depends on, together with `MIN_RUNNER_VERSION` in src/lib/orchestrator/runner-config.ts,
 * so the dashboard can tell an operator that their runner host still runs an older image.
 *
 * 1.3.0  start-up window, port detection, private database networking (PR #19)
 * 1.4.0  session cookies stripped from proxied traffic; version on /health
 * 1.5.0  stack templates: generated Dockerfiles for Node/SPA/Python/Go/Rust/PHP/Java/Ruby/Deno/Bun
 *        (RUNNER_BUILDER / SYNCBAY_BUILDER, RUNNER_BUILD_CA_FILE, RUNNER_BUILD_NETWORK); read-only
 *        volume routes /api/volumes/:id/{stat,files,file}; health-monitor restarting page; update status
 * 1.6.0  managed Postgres with extensions (POST /api/databases `extensions: ["vector"]` → pgvector
 *        image + CREATE EXTENSION; native mode creates it or fails clearly); `engine: "valkey"` for Redis
 * 1.7.0  proxied app traffic (x-target-port / __sb_port) needs `x-syncbay-proxy-auth` for that port and
 *        reaches only live app instances (401 / 404 unknown_target); no implicit single-port fallback;
 *        app containers labelled and re-adopted after a daemon restart; RUNNER_PROXY_AUTH=off escape hatch
 * 1.7.1  build cache: Dockerfile/template builds use BUILDKIT_INLINE_CACHE=1 + --cache-from on
 *        incremental deploys; stable `syncbay-<service>:buildcache` tag updated on each success;
 *        strategy + stack exposed in GET /api/builds/:id metadata
 * 1.8.0  runner-mediated database operations: POST /api/databases/:id/{query,restore}
 *        for Query Studio / seed / restore on loopback-published managed databases (PR #107)
 * 1.9.0  small-host build caps: BuildKit builder memory/swap/CPU/max-parallelism caps with
 *        fingerprint drift recreate, micro heap validated to 384-512 MB with thread caps on
 *        install/build/prune, /health resources (RAM/swap/heap/concurrency/builder limits)
 * 1.11.0  static nginx template runs as the nginx user (cap-drop=ALL killed the root
 *        master at setgid) with envsubst pinned to $PORT; builder memory ceiling raised
 *        (896m micro / 1536m at 2-2.5 GiB, swap 2x) and micro install heap capped at
 *        384 MB so `npm ci` on large lockfiles fits beside buildkitd
 * 1.11.1  database backup/restore pipelines run under bash, not `sh` (dash on
 *        bookworm-slim rejects `set -o pipefail`, so every restore died before
 *        curl ran; backup also gains pipefail so a failed pg_dump can't report
 *        success)
 * 1.11.2  static nginx template bakes the listen port at build time (no envsubst
 *        template / stock entrypoint as non-root) and tenant containers get
 *        ip_unprivileged_port_start=0 so non-root images can bind low service ports
 * 1.11.3  stock-nginx customer Dockerfiles (root entrypoint envsubst + worker
 *        setgid) get minimal cap-adds at launch, detected from the built
 *        image config; generated-template images (USER nginx) unchanged
 * 1.11.6  buildx builder worker probe/recovery: bootstrap-inspect must show a
 *        running worker; closed-worker builders are recreated keep-state and
 *        the build retried once instead of failing the deployment
 * 1.11.7  prebuilt replica execution: identical containers per artifact,
 *        per-replica probe, replicaPorts in job metadata
 * 1.11.8  registry persistence: job hostnames persist in the state volume,
 *        exited labelled containers with a launch spec are restarted and
 *        re-adopted, and tunnel ingress + edge routes are rebuilt from
 *        persisted ACTIVE jobs after a daemon restart/host resize
 * 1.11.9  prebuilt tarball download/extract streams through disk: the whole
 *        gzip + gunzipped tar no longer sit in daemon memory, which OOM-
 *        killed the 192 MiB-capped runner mid-deploy on large artifacts
 */
export const RUNNER_VERSION = "1.11.9";
