/**
 * Database restore: presigns a GET for a backup object in R2_BACKUP_BUCKET and
 * asks the runner to stream it into the target container (docker exec psql,
 * ON_ERROR_STOP). The control plane never connects to the runner-local DB
 * directly — its stored URL host is loopback on the runner.
 *
 * Restore ingress (external dump upload): an OWNER/ADMIN asks the control
 * plane for a short-lived presigned PUT bound to one exact server-generated
 * key `backups/<databaseId>/restore-ingress-<ts>-<random>.sql.gz`, the exact
 * byte size and the SHA-256 checksum (signed into the PUT, so R2 rejects a
 * different body). Before restoring, the object is HEAD-validated (size,
 * checksum, metadata); after a successful restore the ingress dump object is
 * deleted so an uploaded dump never lingers as a restorable backup.
 */
import { randomBytes } from "node:crypto";
import { runnerFetch } from "@/lib/runner-client";
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  browserUploadPresignOptions,
  ensureBrowserUploadCors,
  r2BrowserUploadClientConfig,
  resolvePlatformBucket,
} from "@/lib/storage/r2-browser-cors";

const platformBucket = resolvePlatformBucket();
const BACKUP_BUCKET = platformBucket.bucket;
const RESTORE_TTL_SECS = 3600;

/** Presigned-PUT lifetime for restore ingress: short, clamped 60–900 s. */
export function restoreIngressTtlSecs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.RESTORE_INGRESS_TTL_SECS);
  return Number.isFinite(n) && n > 0 ? Math.min(900, Math.max(60, Math.floor(n))) : 900;
}

/** Max accepted dump size (default 512 MiB, `RESTORE_INGRESS_MAX_BYTES`). */
export function restoreIngressMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.RESTORE_INGRESS_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 512 * 1024 * 1024;
}

const DATABASE_ID_RE = /^[A-Za-z0-9_-]+$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface RestoreIngressInput {
  sizeBytes: number;
  /** Lowercase hex SHA-256 of the exact bytes that will be PUT. */
  checksumSha256: string;
}

/** Validates/normalises ingress size + checksum; throws with a client-safe message. */
export function validateRestoreIngressInput(
  input: { sizeBytes: unknown; checksumSha256: unknown },
  maxBytes: number = restoreIngressMaxBytes()
): RestoreIngressInput {
  const sizeBytes = Number(input.sizeBytes);
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1) throw new Error("sizeBytes must be a positive integer");
  if (sizeBytes > maxBytes) throw new Error(`Dump is too large: ${sizeBytes} bytes exceeds the ${maxBytes}-byte restore ingress limit`);
  const checksumSha256 = String(input.checksumSha256 || "").trim().toLowerCase();
  if (!SHA256_HEX_RE.test(checksumSha256)) throw new Error("checksumSha256 must be 64 lowercase hex characters (SHA-256 of the dump)");
  return { sizeBytes, checksumSha256 };
}

export function sha256HexToBase64(hex: string): string {
  return Buffer.from(hex, "hex").toString("base64");
}

/** The one exact key shape an ingress upload may use for a database. */
export function restoreIngressKey(databaseId: string, now: number = Date.now(), randomHex: string = randomBytes(16).toString("hex")): string {
  if (!DATABASE_ID_RE.test(databaseId)) throw new Error("Invalid database id");
  if (!/^[0-9a-f]{32}$/.test(randomHex)) throw new Error("Invalid ingress key entropy");
  return `backups/${databaseId}/restore-ingress-${now}-${randomHex}.sql.gz`;
}

export function isRestoreIngressKey(key: string, databaseId: string): boolean {
  if (!DATABASE_ID_RE.test(databaseId)) return false;
  return new RegExp(`^backups/${databaseId}/restore-ingress-\\d+-[0-9a-f]{32}\\.sql\\.gz$`).test(key);
}

/** Exact own-prefix check for any backup key (no traversal, no other database). */
export function isExactBackupKey(key: string, databaseId: string): boolean {
  if (!DATABASE_ID_RE.test(databaseId) || key.includes("..") || key.includes("\\")) return false;
  const prefix = `backups/${databaseId}/`;
  if (!key.startsWith(prefix)) return false;
  const rest = key.slice(prefix.length);
  return rest.length > 0 && !rest.includes("/");
}

function getR2Client(): S3Client | null {
  const endpoint = process.env.R2_ENDPOINT;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!endpoint || !accessKeyId || !secretAccessKey || !BACKUP_BUCKET) return null;
  return new S3Client(r2BrowserUploadClientConfig(endpoint, { accessKeyId, secretAccessKey }, BACKUP_BUCKET));
}

export interface RestoreIngressUpload {
  uploadUrl: string;
  backupKey: string;
  databaseId: string;
  expiresAt: string;
  expiresInSeconds: number;
  method: "PUT";
  /** Headers the PUT must send verbatim; they are bound into the signature. */
  requiredHeaders: Record<string, string>;
}

/**
 * Mints the presigned PUT. ContentLength + ChecksumSHA256 are signed, so the
 * URL can only ever upload the declared bytes to the exact generated key.
 */
export async function createRestoreIngressUpload(
  databaseId: string,
  rawInput: { sizeBytes: unknown; checksumSha256: unknown }
): Promise<{ ok: true; upload: RestoreIngressUpload } | { ok: false; error: string }> {
  const client = getR2Client();
  if (!client) return { ok: false, error: platformBucket.error || "R2 backup storage not configured (R2_BACKUP_BUCKET/R2_ENDPOINT/keys)" };
  let input: RestoreIngressInput;
  try {
    input = validateRestoreIngressInput(rawInput);
  } catch (err: any) {
    return { ok: false, error: err?.message || "Invalid restore ingress input" };
  }
  try {
    await ensureBrowserUploadCors(client, BACKUP_BUCKET);
  } catch (err: any) {
    return { ok: false, error: err?.message || "R2 browser-upload CORS setup failed" };
  }
  const backupKey = restoreIngressKey(databaseId);
  const checksumBase64 = sha256HexToBase64(input.checksumSha256);
  const expiresInSeconds = restoreIngressTtlSecs();
  const requiredHeaders = {
    "content-type": "application/gzip",
    "content-length": String(input.sizeBytes),
    "x-amz-checksum-sha256": checksumBase64,
    "x-amz-meta-sha256": input.checksumSha256,
    "x-amz-meta-restore-ingress": "1",
  };
  const uploadUrl = await getSignedUrl(
    client,
    new PutObjectCommand({
      Bucket: BACKUP_BUCKET,
      Key: backupKey,
      ContentType: "application/gzip",
      ContentLength: input.sizeBytes,
      ChecksumSHA256: checksumBase64,
      Metadata: { sha256: input.checksumSha256, "restore-ingress": "1" },
    }),
    browserUploadPresignOptions(expiresInSeconds, requiredHeaders)
  );
  return {
    ok: true,
    upload: {
      uploadUrl,
      backupKey,
      databaseId,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
      expiresInSeconds,
      method: "PUT",
      requiredHeaders,
    },
  };
}

export interface RestoreIngressHead {
  ContentLength?: number;
  ContentType?: string;
  ChecksumSHA256?: string;
  Metadata?: Record<string, string>;
}

/**
 * Pure HEAD validation for an ingress object: exact size bounds, gzip type,
 * and the stored checksum must match the metadata declared at mint time (and
 * the caller's expectation, when supplied). Fails closed on missing checksum.
 */
export function validateRestoreIngressHead(
  head: RestoreIngressHead,
  expected: { sizeBytes?: number; checksumSha256?: string } = {},
  maxBytes: number = restoreIngressMaxBytes()
): { ok: true; sizeBytes: number; checksumSha256: string } | { ok: false; error: string } {
  const sizeBytes = head.ContentLength;
  if (!Number.isInteger(sizeBytes) || (sizeBytes as number) < 1) return { ok: false, error: "Restore dump object is missing or empty" };
  if ((sizeBytes as number) > maxBytes) return { ok: false, error: `Restore dump is too large: ${sizeBytes} bytes exceeds the ${maxBytes}-byte limit` };
  if (expected.sizeBytes !== undefined && sizeBytes !== expected.sizeBytes)
    return { ok: false, error: `Restore dump size mismatch: expected ${expected.sizeBytes} bytes, found ${sizeBytes}` };
  if (head.ContentType && head.ContentType !== "application/gzip")
    return { ok: false, error: `Restore dump must be application/gzip, found ${head.ContentType}` };
  const declared = String(head.Metadata?.sha256 || "").toLowerCase();
  if (!SHA256_HEX_RE.test(declared) || head.Metadata?.["restore-ingress"] !== "1")
    return { ok: false, error: "Restore dump was not minted through restore ingress" };
  if (!head.ChecksumSHA256) return { ok: false, error: "Restore dump has no stored SHA-256 checksum; refusing to restore unverified bytes" };
  if (head.ChecksumSHA256 !== sha256HexToBase64(declared))
    return { ok: false, error: "Restore dump checksum mismatch: stored bytes do not match the declared SHA-256" };
  if (expected.checksumSha256 && declared !== expected.checksumSha256.toLowerCase())
    return { ok: false, error: "Restore dump checksum does not match the expected SHA-256" };
  return { ok: true, sizeBytes: sizeBytes as number, checksumSha256: declared };
}

/** HEAD-validates an ingress object in R2 before it may be restored. */
export async function validateRestoreIngressObject(
  databaseId: string,
  backupKey: string,
  expected: { sizeBytes?: number; checksumSha256?: string } = {}
): Promise<{ ok: true; sizeBytes: number; checksumSha256: string } | { ok: false; error: string }> {
  if (!isRestoreIngressKey(backupKey, databaseId)) return { ok: false, error: "Invalid restore ingress key for this database" };
  const client = getR2Client();
  if (!client) return { ok: false, error: platformBucket.error || "R2 backup storage not configured (R2_BACKUP_BUCKET/R2_ENDPOINT/keys)" };
  try {
    const head = await client.send(
      new HeadObjectCommand({ Bucket: BACKUP_BUCKET, Key: backupKey, ChecksumMode: "ENABLED" })
    );
    return validateRestoreIngressHead(head, expected);
  } catch (err: any) {
    return { ok: false, error: `Restore dump not found or unreadable (${err?.name || "head failed"})` };
  }
}

/** Deletes an ingress dump object. Only exact ingress keys may be deleted this way. */
export async function deleteRestoreIngressObject(databaseId: string, backupKey: string): Promise<{ ok: boolean; error?: string }> {
  if (!isRestoreIngressKey(backupKey, databaseId)) return { ok: false, error: "Refusing to delete a non-ingress backup object" };
  const client = getR2Client();
  if (!client) return { ok: false, error: platformBucket.error || "R2 backup storage not configured" };
  try {
    await client.send(new DeleteObjectCommand({ Bucket: BACKUP_BUCKET, Key: backupKey }));
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || "delete failed" };
  }
}

export async function restoreDatabase(
  databaseId: string,
  backupKey: string
): Promise<{ ok: boolean; error?: string }> {
  if (!isExactBackupKey(backupKey, databaseId)) return { ok: false, error: "Invalid backup key for this database" };
  const client = getR2Client();
  if (!client) return { ok: false, error: platformBucket.error || "R2 backup storage not configured (R2_BACKUP_BUCKET/R2_ENDPOINT/keys)" };
  const presignedUrl = await getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: BACKUP_BUCKET, Key: backupKey }),
    { expiresIn: RESTORE_TTL_SECS }
  );
  try {
    const res = await runnerFetch(`/api/databases/${databaseId}/restore`, {
      method: "POST",
      body: { presignedUrl, confirmEmpty: true, format: backupKey.endsWith(".gz") ? "gzip" : "plain" },
      timeoutMs: 600_000,
    });
    if (!res.ok) {
      const err = await res.text().catch(() => `HTTP ${res.status}`);
      return { ok: false, error: err.slice(0, 500) };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || "restore failed" };
  }
}
