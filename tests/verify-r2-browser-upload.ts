import assert from "node:assert";
import fs from "node:fs";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  browserUploadCorsRule,
  browserUploadOrigins,
  browserUploadPresignOptions,
  normalizeR2Endpoint,
  r2BrowserUploadClientConfig,
  resolvePlatformBucket,
} from "../src/lib/storage/r2-browser-cors";

const rule = browserUploadCorsRule({} as NodeJS.ProcessEnv);
assert.ok(rule.AllowedOrigins.some((o) => o === "https://syncbay.app"));
assert.deepEqual(rule.AllowedMethods, ["PUT"]);
assert.ok(rule.AllowedHeaders.includes("content-length"));
assert.ok(rule.AllowedHeaders.includes("x-amz-checksum-sha256"));
assert.ok(rule.AllowedHeaders.includes("x-amz-meta-*"));
// Env extras: exact https origins only, no wildcards/paths.
const origins = browserUploadOrigins({ R2_BROWSER_UPLOAD_ORIGINS: "https://preview.example.com,https://*.evil.com,https://x.com/path" } as any);
assert.ok(origins.some((o) => o === "https://preview.example.com"));
assert.ok(!origins.some((o) => o.includes("*") || o.includes("/path")));

const read = (p: string) => fs.readFileSync(p, "utf8");
assert.ok(read("next.config.ts").includes("https://*.r2.cloudflarestorage.com"), "CSP connect-src allows R2 endpoint");
assert.ok(read("src/lib/database/restore.ts").includes("ensureBrowserUploadCors"), "restore mint ensures bucket CORS");
assert.ok(read("src/lib/prebuilt-tarball.ts").includes("ensureBrowserUploadCors"), "tarball mint ensures bucket CORS");
const ui = read("src/components/services/tarball-upload.tsx");
assert.ok(ui.includes("createTarballUpload") && ui.includes("deployment.trigger"), "tarball UI uploads then deploys");
assert.ok(read("src/app/dashboard/services/[id]/page.tsx").includes("<TarballUpload"), "service page hosts tarball route");
assert.ok(read("src/lib/database/restore.ts").includes("browserUploadPresignOptions(expiresInSeconds, requiredHeaders)"), "restore presign signs required headers");
assert.ok(read("src/lib/prebuilt-tarball.ts").includes("browserUploadPresignOptions(exp,requiredHeaders)"), "tarball presign signs required headers");


// Platform bucket: no R2_BUCKET_NAME fallback, tenant sb-bkt-* refused.
assert.equal(resolvePlatformBucket({ R2_BUCKET_NAME: "sb-bkt-abc123-emochipk" } as any).bucket, "");
assert.ok(resolvePlatformBucket({ R2_BACKUP_BUCKET: "sb-bkt-abc123-emochipk" } as any).error?.includes("syncbay-backups"));
assert.equal(resolvePlatformBucket({ R2_BACKUP_BUCKET: "syncbay-backups" } as any).bucket, "syncbay-backups");
assert.ok(!read("src/lib/database/restore.ts").includes("R2_BUCKET_NAME"), "restore has no tenant-bucket fallback");
assert.ok(!read("src/lib/prebuilt-tarball.ts").includes("R2_BUCKET_NAME"), "tarball has no tenant-bucket fallback");
// Endpoint normalisation: bucket-scoped endpoints must not double-host.
assert.equal(normalizeR2Endpoint("https://syncbay-backups.acct.r2.cloudflarestorage.com", "syncbay-backups"), "https://acct.r2.cloudflarestorage.com");
assert.equal(normalizeR2Endpoint("https://acct.r2.cloudflarestorage.com/syncbay-backups", "syncbay-backups"), "https://acct.r2.cloudflarestorage.com");
assert.equal(normalizeR2Endpoint("https://acct.eu.r2.cloudflarestorage.com"), "https://acct.eu.r2.cloudflarestorage.com");
assert.equal(normalizeR2Endpoint("https://acct.r2.cloudflarestorage.com"), "https://acct.r2.cloudflarestorage.com");
assert.ok(ui.includes('id="prebuilt-tarball"'), "tarball card is anchor-addressable");

// Regression: default getSignedUrl hoists x-amz-checksum-*/x-amz-meta-* into
// the query string and signs only content-length;host, while the dashboard
// sends them as headers too -> R2 rejects the PUT as opaque "Failed to fetch"
// even with valid CORS. Every required header must be signed, none hoisted.
async function main() {
  const requiredHeaders = {
    "content-type": "application/gzip",
    "content-length": "123",
    "x-amz-checksum-sha256": Buffer.alloc(32, 1).toString("base64"),
    "x-amz-meta-sha256": "a".repeat(64),
    "x-amz-meta-restore-ingress": "1",
  };
  const client = new S3Client(
    r2BrowserUploadClientConfig("https://backups.acct.r2.cloudflarestorage.com", {
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
    }, "backups")
  );
  const uploadUrl = new URL(
    await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: "backups",
        Key: "backups/db/restore-ingress-1-abc.sql.gz",
        ContentType: "application/gzip",
        ContentLength: 123,
        ChecksumSHA256: requiredHeaders["x-amz-checksum-sha256"],
        Metadata: { sha256: "a".repeat(64), "restore-ingress": "1" },
      }),
      browserUploadPresignOptions(900, requiredHeaders)
    )
  );
  assert.equal(uploadUrl.hostname, "backups.acct.r2.cloudflarestorage.com");
  const signedHeaders = (uploadUrl.searchParams.get("X-Amz-SignedHeaders") || "").split(";");
  for (const header of [...Object.keys(requiredHeaders), "host"]) {
    assert.ok(signedHeaders.includes(header), `signed headers include ${header}`);
  }
  for (const param of uploadUrl.searchParams.keys()) {
    assert.ok(!param.toLowerCase().startsWith("x-amz-checksum-"), `checksum not hoisted: ${param}`);
    assert.ok(!param.toLowerCase().startsWith("x-amz-meta-"), `metadata not hoisted: ${param}`);
  }
  console.log("verify-r2-browser-upload: ok");
}
void main();
