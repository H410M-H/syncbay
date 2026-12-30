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
    AllowedHeaders: ["content-type", "x-amz-checksum-sha256", "x-amz-meta-*"],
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
