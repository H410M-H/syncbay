import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireService, apiError } from "@/lib/api/service-access";
import { createTarballUpload } from "@/lib/prebuilt-tarball";

export const dynamic = "force-dynamic";

/**
 * Presigned prebuilt-tarball upload for CLI/CI — token equivalent of the
 * dashboard tarball page. FULL_ACCESS. Previous artifact is retained until
 * a new deploy is ACTIVE (retention: engine no longer deletes on success),
 * so rollback/redeploy of the last-known-good tarball keeps working.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const r = await requireService(req, id, "FULL_ACCESS");
    if ("error" in r) return r.error;
    const body = await req.json();
    const result = await createTarballUpload(id, body);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    await (db.service as any).update({ where: { id }, data: { sourceType: "prebuilt-tarball", artifactKey: result.upload.artifactKey, artifactSha256: result.upload.checksumSha256, artifactSizeBytes: result.upload.sizeBytes, artifactCommitSha: result.upload.commitSha, artifactNodeMajor: result.upload.nodeMajor, artifactArch: result.upload.arch } });
    if (r.auth.userId) {
      await db.auditLogEntry.create({ data: { workspaceId: r.auth.workspaceId, actorUserId: r.auth.userId, action: "service.tarball_ingress_requested", metadata: { serviceId: id, artifactKey: result.upload.artifactKey, sizeBytes: result.upload.sizeBytes, checksumSha256: result.upload.checksumSha256, commitSha: result.upload.commitSha, via: "api-token" } } }).catch(() => null);
    }
    return NextResponse.json({ upload: result.upload });
  } catch (err: any) { return apiError(err); }
}
