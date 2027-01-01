# Prebuilt tarball deploy

Deploy a Next.js standalone build without building on the runner.

## Direct route (UI)

`/dashboard/services/<serviceId>/tarball`

That page is the route — no drawer hunting in the project console. The
project console's per-service **📦 Tarball deploy** button links to it.
OWNER/ADMIN only (enforced server-side).

## Artifact

`.tar.gz` (max 512 MiB) containing at its root:

- `server.js` (Next.js `output: "standalone"`)
- `.next/static/`
- `public/`

No secrets in the artifact; runtime env is injected by Syncbay at launch.
The artifact is **retained** after a successful (ACTIVE) deploy as the
last-known-good build, so redeploy/rollback works without a fresh upload.
A new upload supersedes it; superseded artifacts are garbage-collected
separately, never deleted inline during deploy.

## API (tRPC, authenticated session)

CLI/CI: `syncbay deploy --tarball app.tar.gz --service <id> --commit <sha>`
(FULL_ACCESS token) uses `POST /api/v1/services/<id>/tarball-upload`.
The UI uses two tRPC mutations:

1. `data.createTarballUpload` — input
   `{ serviceId, sizeBytes, checksumSha256, commitSha, nodeMajor, arch }`.
   Returns a presigned R2 PUT `uploadUrl` + `requiredHeaders` (900s TTL,
   exact server-generated key, size + SHA-256 signed). Flips the service
   to `sourceType: "prebuilt-tarball"`. OWNER/ADMIN only.
2. `PUT` the tarball bytes to `uploadUrl` with exactly `requiredHeaders`.
3. `deployment.trigger` — input `{ serviceId, commitMessage }`.

The runner downloads the artifact, verifies SHA-256 fail-closed, rejects
path traversal / symlink / device entries, requires
`server.js` + `.next/static` + `public`, and launches it through the
normal env-injection / health-probe / rollback path.
