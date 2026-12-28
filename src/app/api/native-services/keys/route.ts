import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { auth } from "@/lib/auth";
import { generateServiceKey, SERVICE_KEY_KINDS, type ServiceKeyKind } from "@/lib/native-services/core";
import { quotaStatus } from "@/lib/native-services/store";

export const dynamic = "force-dynamic";

/**
 * Native-services ServiceKey management (N0.1).
 * GET  ?workspaceId=… — keys (prefix only, never the secret) + quota status
 *                        including the visible paused state.
 * POST { workspaceId, name, kind, projectId?, serviceId?, environment?,
 *        allowedOrigins?, monthlyQuota? } — returns the raw key once.
 * Only the SHA-256 hash is stored.
 */

async function membership(userId: string, workspaceId: string) {
  return db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true },
  });
}

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspaceId = req.nextUrl.searchParams.get("workspaceId") || "";
  if (!workspaceId) return NextResponse.json({ error: "workspaceId is required" }, { status: 400 });
  const member = await membership(session.user.id, workspaceId);
  if (!member || member.role === "VIEWER") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const keys = await db.serviceKey.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, name: true, kind: true, keyPrefix: true, projectId: true, serviceId: true,
      environment: true, allowedOrigins: true, monthlyQuota: true, lastUsedAt: true,
      revokedAt: true, createdAt: true,
    },
  });
  const usage = await quotaStatus(workspaceId);
  return NextResponse.json({ keys, usage, paused: usage.some((u) => u.state === "paused") });
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
  if (!workspaceId) return NextResponse.json({ error: "workspaceId is required" }, { status: 400 });
  const member = await membership(session.user.id, workspaceId);
  if (!member || (member.role !== "OWNER" && member.role !== "ADMIN")) {
    return NextResponse.json({ error: "Only workspace Owners and Admins can create service keys" }, { status: 403 });
  }
  const kind = typeof body.kind === "string" ? (body.kind.toUpperCase() as ServiceKeyKind) : "SECRET";
  if (!SERVICE_KEY_KINDS.includes(kind)) {
    return NextResponse.json({ error: `kind must be one of ${SERVICE_KEY_KINDS.join(", ")}` }, { status: 400 });
  }
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 64) : "Service key";
  const projectId = typeof body.projectId === "string" && body.projectId ? body.projectId : null;
  const serviceId = typeof body.serviceId === "string" && body.serviceId ? body.serviceId : null;
  if (projectId) {
    const project = await db.project.findFirst({ where: { id: projectId, workspaceId, deletedAt: null }, select: { id: true } });
    if (!project) return NextResponse.json({ error: "Project not found in this workspace" }, { status: 400 });
  }
  if (serviceId) {
    const service = await db.service.findFirst({
      where: { id: serviceId, deletedAt: null, environment: { project: { workspaceId, deletedAt: null } } },
      select: { id: true, environment: { select: { projectId: true } } },
    });
    if (!service) return NextResponse.json({ error: "Service not found in this workspace" }, { status: 400 });
    if (projectId && service.environment.projectId !== projectId) {
      return NextResponse.json({ error: "Service does not belong to the given project" }, { status: 400 });
    }
  }
  const allowedOrigins = Array.isArray(body.allowedOrigins)
    ? body.allowedOrigins.filter((o): o is string => typeof o === "string").map((o) => o.trim()).filter(Boolean).slice(0, 20)
    : [];
  const monthlyQuota =
    typeof body.monthlyQuota === "number" && Number.isFinite(body.monthlyQuota) && body.monthlyQuota > 0
      ? Math.floor(body.monthlyQuota)
      : null;
  const environment =
    typeof body.environment === "string" && /^[a-z0-9-]{1,32}$/i.test(body.environment)
      ? body.environment.toLowerCase()
      : "production";

  const { rawKey, keyHash, keyPrefix } = generateServiceKey(kind);
  const key = await db.serviceKey.create({
    data: {
      workspaceId, projectId, serviceId, name, kind, keyHash, keyPrefix,
      allowedOrigins, monthlyQuota, environment, createdById: session.user.id,
    },
    select: { id: true, name: true, kind: true, keyPrefix: true, environment: true, createdAt: true },
  });
  await db.auditLogEntry.create({
    data: {
      workspaceId, actorUserId: session.user.id, action: "service_key.created",
      metadata: { keyId: key.id, name, kind, projectId, serviceId },
    },
  }).catch(() => null);
  return NextResponse.json({ ...key, rawKey, note: "Store this key now — it is shown once and only its hash is kept." }, { status: 201 });
}
