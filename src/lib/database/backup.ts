/**
 * Database backup: triggers pg_dump on the runner, uploads to R2, records metadata.
 *
 * Flow:
 *  1. Create a DatabaseBackup row (PENDING)
 *  2. Generate a presigned PUT URL for R2
 *  3. POST to runner /api/databases/:runnerDbId/backup with the presigned URL
 *  4. Runner runs: pg_dump | gzip | curl -T - <presignedUrl>
 *  5. Mark backup COMPLETED or FAILED
 *
 * Called by runDatabaseBackups() from the weekly sweep.
 */

import { db } from "@/lib/db";
import { runnerFetch } from "@/lib/runner-client";
import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const BACKUP_BUCKET = process.env.R2_BACKUP_BUCKET || process.env.R2_BUCKET_NAME || "";
const BACKUP_TTL_SECS = 3600; // presigned URL valid for 1 hour

function getR2Client(): S3Client | null {
  const endpoint = process.env.R2_ENDPOINT;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!endpoint || !accessKeyId || !secretAccessKey || !BACKUP_BUCKET) return null;
  return new S3Client({
    endpoint,
    region: "auto",
    credentials: { accessKeyId, secretAccessKey },
  });
}

async function presignBackupUpload(r2Key: string): Promise<string | null> {
  const client = getR2Client();
  if (!client) return null;
  const cmd = new PutObjectCommand({
    Bucket: BACKUP_BUCKET,
    Key: r2Key,
    ContentType: "application/gzip",
  });
  return getSignedUrl(client, cmd, { expiresIn: BACKUP_TTL_SECS });
}

export async function backupDatabase(databaseId: string): Promise<{ ok: boolean; error?: string }> {
  const dbInst = await db.databaseInstance.findUnique({
    where: { id: databaseId },
    select: { id: true, provider: true, containerId: true, status: true },
  });
  if (!dbInst || dbInst.status !== "ACTIVE") return { ok: false, error: "Database not active" };
  if (dbInst.provider !== "POSTGRES") return { ok: false, error: "Only Postgres backups supported" };

  const r2Key = `backups/${databaseId}/${Date.now()}.sql.gz`;
  const backup = await db.databaseBackup.create({
    data: { databaseId, r2Key, status: "RUNNING" },
  });

  const presignedUrl = await presignBackupUpload(r2Key);
  if (!presignedUrl) {
    await db.databaseBackup.update({ where: { id: backup.id }, data: { status: "FAILED", errorMessage: "R2 not configured", completedAt: new Date() } });
    return { ok: false, error: "R2 not configured" };
  }

  try {
    const res = await runnerFetch(`/api/databases/${databaseId}/backup`, {
      method: "POST",
      body: { presignedUrl },
      timeoutMs: 300_000, // pg_dump can take a while
    });
    if (!res.ok) {
      const err = await res.text().catch(() => `HTTP ${res.status}`);
      throw new Error(err.slice(0, 300));
    }
    await res.json().catch(() => null);
    // Verify the object actually landed in R2 before calling the backup
    // COMPLETED: a runner-reported success with no object is a failed backup.
    const client = getR2Client();
    if (!client) throw new Error("R2 not configured for backup verification");
    const head = await client.send(
      new HeadObjectCommand({ Bucket: BACKUP_BUCKET, Key: r2Key }),
    );
    if (!head.ContentLength || head.ContentLength <= 0) {
      throw new Error("Backup object missing or empty in R2 after upload");
    }
    await db.databaseBackup.update({
      where: { id: backup.id },
      data: { status: "COMPLETED", sizeBytes: BigInt(head.ContentLength), completedAt: new Date() },
    });
    return { ok: true };
  } catch (err: any) {
    const msg = err?.message || "backup failed";
    await db.databaseBackup.update({ where: { id: backup.id }, data: { status: "FAILED", errorMessage: msg.slice(0, 500), completedAt: new Date() } });
    return { ok: false, error: msg };
  }
}

export async function runDatabaseBackups(): Promise<{ attempted: number; ok: number; failed: number }> {
  const dbs = await db.databaseInstance.findMany({
    where: { status: "ACTIVE", provider: "POSTGRES" },
    select: { id: true },
  });
  let ok = 0;
  let failed = 0;
  for (const d of dbs) {
    const result = await backupDatabase(d.id);
    if (result.ok) ok++; else failed++;
  }
  return { attempted: dbs.length, ok, failed };
}
