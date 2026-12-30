/**
 * Tenant image-proxy fallback to the project's linked Syncbay bucket.
 *
 * Migrated storefronts (emochipk) serve product images through their own
 * `/api/images/<key>` route, which reads object storage with app-level
 * S3_* env. Syncbay buckets deliberately have no per-bucket credentials
 * (see bucket router: "No per-bucket credentials are fabricated"), and
 * injecting the platform R2 keys into a tenant container would let that
 * tenant read/write every bucket, including backups. So when the tenant
 * image route fails with a 5xx (missing/invalid app storage env), the
 * edge serves the object itself from a bucket in the same project as the
 * service that owns the exact hostname — platform keys stay server-side,
 * and only that project's buckets are ever consulted.
 */

export interface LinkedBucketImage {
  body: ReadableStream<Uint8Array> | null;
  contentType: string;
  contentLength?: number;
  etag?: string;
  bucketRef: string;
  key: string;
}

export interface ImageFallbackDeps {
  db?: any;
  getObject?: (
    bucketRef: string,
    key: string
  ) => Promise<{ body: ReadableStream<Uint8Array> | null; contentType?: string; contentLength?: number; etag?: string } | null>;
}

const IMAGE_CONTENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif", "image/svg+xml"]);

/**
 * Object key for a tenant `/api/images/<key>` pathname, or null when the
 * path is not an image-proxy path or the key is unsafe. Traversal, empty
 * segments, backslashes and NULs are rejected — the key is only ever used
 * as an S3 object key inside the owning project's buckets.
 */
export function imageProxyKey(pathname: string): string | null {
  const prefix = "/api/images/";
  if (!pathname.startsWith(prefix)) return null;
  const raw = pathname.slice(prefix.length);
  if (!raw) return null;
  const segments: string[] = [];
  for (const part of raw.split("/")) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (!segment || segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\") || segment.includes("\0")) {
      return null;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

export function safeImageContentType(contentType?: string | null): string {
  const value = (contentType || "").split(";")[0].trim().toLowerCase();
  return IMAGE_CONTENT_TYPES.has(value) ? value : "application/octet-stream";
}

/**
 * Serve `key` from a bucket in the same project as the service owning
 * `host` (exact Domain hostname only — never fuzzy, never another
 * tenant's project). Returns null when the host, project, bucket or
 * object does not resolve, so the caller can return the tenant's
 * original response unchanged.
 */
export async function serveLinkedBucketImage(
  host: string,
  key: string,
  deps: ImageFallbackDeps = {}
): Promise<LinkedBucketImage | null> {
  const hostname = (host || "").trim().toLowerCase().replace(/\.$/, "");
  if (!hostname || !key) return null;
  try {
    const db = deps.db ?? (await import("@/lib/db")).db;
    const domain = await db.domain.findFirst({
      where: { hostname, service: { deletedAt: null } },
      include: { service: { include: { environment: { select: { projectId: true } } } } },
    });
    const projectId = domain?.service?.environment?.projectId;
    if (!projectId) return null;
    const buckets = await db.bucket.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      select: { r2BucketRef: true },
    });
    if (!buckets?.length) return null;
    const getObject =
      deps.getObject ??
      (async (bucketRef: string, objectKey: string) => {
        const { getBucketObject } = await import("@/lib/storage-provider");
        return getBucketObject(bucketRef, objectKey);
      });
    for (const bucket of buckets) {
      const object = await getObject(bucket.r2BucketRef, key).catch(() => null);
      if (object) {
        return {
          body: object.body,
          contentType: safeImageContentType(object.contentType),
          contentLength: object.contentLength,
          etag: object.etag,
          bucketRef: bucket.r2BucketRef,
          key,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}
