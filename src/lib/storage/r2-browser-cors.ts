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
  credentials: { accessKeyId: string; secretAccessKey: string }
) {
  return {
    endpoint,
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
