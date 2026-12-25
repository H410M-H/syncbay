# Build performance — profile and levers

## Where a clean build spends its time (portfolio, Next.js 16, t3.micro 1 GiB)

Observed 2026-12-25: shallow clone seconds; `npm ci` ~25 s (479 packages) when layers are
cold; `next build` (Turbopack) is the dominant phase on 1–2 burstable vCPUs with a 640 MB
heap cap and swap; image export/load and container start follow. A same-commit Fast Redeploy
reuses the image and finishes in ~5 s — that path is already instant. Code-change builds are
bounded by framework compile on the micro; no backend change makes a cold Next compile
instant on 1 GiB, so the levers are cache hit rate, image size, and not redoing work.

## What the runner already does

- Stable per-service workspace, shallow clone, queue dedupe (superseded builds cancelled),
  1 concurrent build on small hosts, heap cap, build/clone timeouts.
- BuildKit cache mounts per service (npm/pnpm/yarn/bun, pip/uv, go, cargo, `.next/cache`, …):
  downloads and framework incremental caches survive even clean rebuilds.
- Artifact reuse: same commit redeploys skip the build entirely.
- docker-container BuildKit builder with local layer cache (`mode=min`).

## Added in this change

- **Clean rebuilds export cache.** Previously a clean rebuild bypassed the container builder
  and cache export entirely, so the expensive build it just paid for warmed nothing. Now it
  still rebuilds every layer (`--no-cache`, no cache import) but exports the result.
- **Multi-stage Node images with dev-dependency pruning** (`npm prune --omit=dev` /
  `pnpm prune --prod`, skipped when the start command needs a dev tool like tsx/nodemon):
  smaller runtime layer, faster export/load/start, less disk churn on the micro.
- **Next.js standalone runtime** when `output: 'standalone'` is detected: only the traced
  `server.js` bundle + `.next/static` + `public/` ship. Recommended for Next services —
  set it in `next.config.*` for the leanest image.
- **Turbopack for bare `next build`** on Next >= 15 (custom build scripts untouched).
  Type checking is deliberately not silently skipped; projects that want that set
  `typescript.ignoreBuildErrors` in their own config and run typecheck in CI.
- **Production build env**: `NODE_ENV=production`, no colour/progress log chatter,
  `UV_THREADPOOL_SIZE` scaled to host CPUs, telemetry already disabled.
- **Optional S3 remote BuildKit cache**: set `RUNNER_BUILDX_CACHE_S3_BUCKET` (plus optional
  region/prefix) on the runner; credentials come from the runner environment or instance
  role. Per-service prefix, `mode=min`. A replacement/second runner starts warm, and the
  micro's disk stops being the cache. Bucket values are validated before reaching the shell.

## Deliberately not done

- **Building on the Vercel control plane**: serverless functions have no Docker daemon and
  tight time/memory limits; they cannot run customer builds. The scale-out path is a remote
  builder pool (GitHub Actions / CodeBuild / bigger EC2) feeding the S3 cache + ECR, with
  the micro runner only pulling and running images — gated on cost approval.
- **Alpine Node runtime**: smaller, but glibc native dependencies (sharp, Prisma engines)
  break; slim stays the safe default.
- **`npm ci --ignore-scripts`**: breaks native/postinstall tooling (esbuild, Prisma).
- **Static-export guessing for SSR Next apps**: only an explicit `output: 'export'` (already
  detected) or `'standalone'` changes the serving mode; guessing would break dynamic routes.
