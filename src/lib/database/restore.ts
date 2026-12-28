/**
 * Database restore: presigns a GET for a backup object in R2_BACKUP_BUCKET and
 * asks the runner to stream it into the target container (docker exec psql,
 * ON_ERROR_STOP). The control plane never connects to the runner-local DB
 * directly — its stored URL host is loopback on the runner.
 */
import { runnerFetch } from "@/lib/runner-client";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const BACKUP_BUCKET = process.env.R2_BACKUP_BUCKET || process.env.R2_BUCKET_NAME || "";
const RESTORE_TTL_SECS = 3600;

function getR2Client(): S3Client | null {
  const endpoint = process.env.R2_ENDPOINT;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!endpoint || !accessKeyId || !secretAccessKey || !BACKUP_BUCKET) return null;
  return new S3Client({ endpoint, region: "auto", credentials: { accessKeyId, secretAccessKey } });
}

export async function restoreDatabase(
  databaseId: string,
  backupKey: string
): Promise<{ ok: boolean; error?: string }> {
  const client = getR2Client();
  if (!client) return { ok: false, error: "R2 backup storage not configured (R2_BACKUP_BUCKET/R2_ENDPOINT/keys)" };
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
