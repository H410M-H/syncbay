/**
 * Browser direct-to-R2 uploads (restore ingress, prebuilt tarball) PUT to a
 * presigned URL from the dashboard origin. Two gates must both pass:
 *  1. CSP connect-src must allow the R2 endpoint (next.config.ts).
 *  2. The bucket must answer the CORS preflight for PUT + x-amz-* headers.
 * Nothing configured (2), so every browser upload died as an opaque
 * "fetch failed" before the PUT. Ensure the policy at mint time: the
 * presigned URL is already exact-key/checksum bound, CORS only lets the
 * dashboard origin attempt it. Origins are overridable for preview deploys
 * via R2_BROWSER_UPLOAD_ORIGINS (comma-separated, exact origins only).
 */
import { PutBucketCorsCommand, type S3Client } from "@aws-sdk/client-s3";

export function browserUploadOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const extra = (env.R2_BROWSER_UPLOAD_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(s) || /^http:\/\/localhost(:\d+)?$/.test(s));
  return [...new Set(["https://syncbay.app", "https://www.syncbay.app", "http://localhost:3000", ...extra])];
}

export function browserUploadCorsRule(env: NodeJS.ProcessEnv = process.env) {
  return {
    AllowedOrigins: browserUploadOrigins(env),
    AllowedMethods: ["PUT"],
    AllowedHeaders: ["content-type", "content-length", "x-amz-checksum-sha256", "x-amz-meta-*"],
    ExposeHeaders: ["etag"],
    MaxAgeSeconds: 3600,
  };
}

const ensured = new Set<string>();

/** Idempotent per process+bucket. Throws with a client-safe message on failure. */
export async function ensureBrowserUploadCors(client: S3Client, bucket: string): Promise<void> {
  if (!bucket || ensured.has(bucket)) return;
  try {
    await client.send(
      new PutBucketCorsCommand({ Bucket: bucket, CORSConfiguration: { CORSRules: [browserUploadCorsRule()] } })
    );
  } catch (err: any) {
    throw new Error(
      `R2 bucket CORS could not be configured for browser uploads (${err?.name || "unknown error"}). ` +
        "Grant the R2 token bucket-CORS permission or set the policy in Cloudflare: PUT from https://syncbay.app with x-amz-* headers."
    );
  }
  ensured.add(bucket);
}

/**
 * S3 client settings for R2 browser-upload presigning. The SDK's default
 * flexible-checksum mode can add checksum data the browser did not declare;
 * explicit ChecksumSHA256 on PutObject is still honoured with WHEN_REQUIRED.
 */
export function r2BrowserUploadClientConfig(
  endpoint: string,
  credentials: { accessKeyId: string; secretAccessKey: string },
  bucket?: string
) {
  return {
    endpoint: normalizeR2Endpoint(endpoint, bucket),
    region: "auto",
    credentials,
    requestChecksumCalculation: "WHEN_REQUIRED" as const,
    responseChecksumValidation: "WHEN_REQUIRED" as const,
  };
}

/**
 * Presigner options for a browser PUT whose requiredHeaders are sent verbatim.
 *
 * By default getSignedUrl hoists x-amz-checksum-* / x-amz-meta-* into query
 * parameters and signs only content-length;host. The dashboard then ALSO sent
 * those x-amz-* values as unsigned headers, so R2 rejected the PUT (surfaced
 * by the browser only as an opaque "Failed to fetch", despite valid CORS).
 * signableHeaders alone still hoists x-amz-*; unhoistableHeaders keeps them
 * as headers, and together every required header is in X-Amz-SignedHeaders.
 */
export function browserUploadPresignOptions(expiresIn: number, requiredHeaders: Record<string, string>) {
  const headers = new Set(Object.keys(requiredHeaders).map((h) => h.toLowerCase()));
  return {
    expiresIn,
    signableHeaders: headers,
    unhoistableHeaders: new Set(headers),
  };
}

/**
 * Platform bucket for backups/artifacts. Only R2_BACKUP_BUCKET counts:
 * falling back to R2_BUCKET_NAME silently presigned browser PUTs against a
 * tenant bucket (sb-bkt-*, see bucketRefFor) while CORS/token were set up
 * for the platform bucket (syncbay-backups), so the browser died with an
 * opaque "Failed to fetch". Tenant-namespace buckets are refused with a
 * config error naming the fix instead of minting a doomed URL.
 */
export function resolvePlatformBucket(env: NodeJS.ProcessEnv = process.env): { bucket: string; error?: string } {
  const bucket = (env.R2_BACKUP_BUCKET || "").trim();
  if (!bucket) return { bucket: "", error: "R2_BACKUP_BUCKET is not set (platform backup/artifact bucket, e.g. syncbay-backups)" };
  if (/^sb-bkt-/i.test(bucket)) {
    return {
      bucket: "",
      error: `R2_BACKUP_BUCKET points at tenant bucket "${bucket}"; set it to the platform bucket (syncbay-backups) — tenant sb-bkt-* buckets are per-project storage, not backup/artifact storage`,
    };
  }
  return { bucket };
}

/**
 * Normalise an R2 endpoint to the account host. Operators sometimes paste a
 * bucket-scoped endpoint (https://<bucket>.<account>.r2.cloudflarestorage.com
 * or https://<account>.r2.cloudflarestorage.com/<bucket>); the SDK then
 * virtual-hosts the bucket again, producing a presigned host like
 * sb-bkt-….<bucket>.<account>.r2… that does not resolve / fails CORS.
 * Jurisdiction hosts (<account>.eu.r2…) are left intact.
 */
export function normalizeR2Endpoint(endpoint: string, bucket?: string): string {
  let url: URL;
  try {
    url = new URL(endpoint.trim());
  } catch {
    return endpoint;
  }
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  const labels = url.hostname.split(".");
  const r2Idx = labels.indexOf("r2");
  if (r2Idx > 1 && labels[r2Idx + 1] === "cloudflarestorage") {
    // labels before "r2": [account] | [account, jurisdiction] | [bucket, account] | [bucket, account, jurisdiction]
    const head = labels.slice(0, r2Idx);
    const jurisdictions = new Set(["eu", "fedramp"]);
    const accountIdx = jurisdictions.has(head[head.length - 1]) ? head.length - 2 : head.length - 1;
    if (accountIdx > 0) {
      const first = head[0];
      // Account ids are hex (no hyphen); a hyphenated first label, or one
      // equal to the bucket, is a bucket label to strip.
      if (first.includes("-") || (bucket && first === bucket)) {
        url.hostname = [...head.slice(1), ...labels.slice(r2Idx)].join(".");
      }
    }
  }
  return url.toString().replace(/\/$/, "");
}
