import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { auth } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** DELETE /api/native-services/keys/:id — revoke a ServiceKey (Owner/Admin). */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const key = await db.serviceKey.findUnique({ where: { id } });
  if (!key) return NextResponse.json({ error: "Service key not found" }, { status: 404 });
  const member = await db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: key.workspaceId, userId: session.user.id } },
    select: { role: true },
  });
  if (!member || (member.role !== "OWNER" && member.role !== "ADMIN")) {
    return NextResponse.json({ error: "Only workspace Owners and Admins can revoke service keys" }, { status: 403 });
  }
  if (key.revokedAt) return NextResponse.json({ id: key.id, revokedAt: key.revokedAt, alreadyRevoked: true });
  const updated = await db.serviceKey.update({ where: { id }, data: { revokedAt: new Date() } });
  await db.auditLogEntry.create({
    data: {
      workspaceId: key.workspaceId, actorUserId: session.user.id, action: "service_key.revoked",
      metadata: { keyId: key.id, name: key.name, kind: key.kind },
    },
  }).catch(() => null);
  return NextResponse.json({ id: updated.id, revokedAt: updated.revokedAt });
}
