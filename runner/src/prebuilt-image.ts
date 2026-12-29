/**
 * Prebuilt OCI image deployments: the image is built outside the production
 * runner (e.g. GitHub Actions) and pinned by digest. The runner only pulls,
 * verifies and starts it, so a heavy Next.js build never saturates the
 * small serving host.
 */
export interface PrebuiltImageRef { ref: string; repository: string; digest: string; }
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const REPO_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+$/;
export function parsePrebuiltImageRef(input: unknown): PrebuiltImageRef {
  if (typeof input !== "string" || !input.trim()) throw new Error("prebuilt image reference is required");
  const ref = input.trim();
  if (/[\s;`$|&><'"\\]/.test(ref) || ref.startsWith("-")) throw new Error(`Invalid prebuilt image reference "${ref}"`);
  const at = ref.lastIndexOf("@");
  if (at < 1) throw new Error("Prebuilt image must be pinned by digest (repository@sha256:<64 hex>); mutable tags are not accepted");
  const repository = ref.slice(0, at).replace(/:[^/:]+$/, "");
  const digest = ref.slice(at + 1);
  if (!DIGEST_RE.test(digest)) throw new Error("Prebuilt image digest must be sha256:<64 lowercase hex>");
  if (!REPO_RE.test(repository)) throw new Error(`Invalid prebuilt image repository "${repository}"`);
  return { ref: `${repository}@${digest}`, repository, digest };
}
export interface ImageInspect { RepoDigests?: string[]; Architecture?: string; Os?: string; Size?: number; }
export function verifyInspectedImage(parsed: PrebuiltImageRef, inspect: ImageInspect, opts: { expectedArch?: string; maxBytes?: number } = {}): { sizeBytes: number; architecture: string } {
  const digests = (inspect.RepoDigests || []).map((d) => d.slice(d.lastIndexOf("@") + 1));
  if (!digests.includes(parsed.digest)) throw new Error(`Image digest mismatch: pulled image does not carry ${parsed.digest}`);
  const arch = inspect.Architecture || "";
  const expected = opts.expectedArch || (process.arch === "x64" ? "amd64" : process.arch);
  if (arch && arch !== expected) throw new Error(`Image architecture ${arch} does not match runner architecture ${expected}; build linux/${expected}`);
  const size = typeof inspect.Size === "number" ? inspect.Size : 0;
  const max = opts.maxBytes ?? Number(process.env.RUNNER_PREBUILT_MAX_IMAGE_BYTES || 2 * 1024 * 1024 * 1024);
  if (size > max) throw new Error(`Prebuilt image size ${size} bytes exceeds limit ${max} bytes`);
  return { sizeBytes: size, architecture: arch || expected };
}
/** Admission snapshot: queue local builds instead of saturating the host. */
export function buildAdmission(snapshot: { totalMemBytes: number; freeMemBytes: number; load1: number; cpus: number }, env: NodeJS.ProcessEnv = process.env): { admit: boolean; reason: string } {
  const minFree = Number(env.RUNNER_BUILD_MIN_FREE_MB || 256) * 1024 * 1024;
  if (snapshot.freeMemBytes < minFree) return { admit: false, reason: `BUILD_QUEUED_RESOURCE_PRESSURE freeMem=${Math.floor(snapshot.freeMemBytes/1048576)}MB` };
  return { admit: true, reason: `freeMem=${Math.floor(snapshot.freeMemBytes/1048576)}MB load1=${snapshot.load1.toFixed(2)} cpus=${snapshot.cpus}` };
}
