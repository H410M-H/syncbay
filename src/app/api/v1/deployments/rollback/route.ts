import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { validateBearerToken, checkScope } from "@/lib/api/auth-token";
import { apiError } from "@/lib/api/service-access";
import { executeInstantRollback } from "@/lib/devops/instant-rollback";

export const dynamic = "force-dynamic";

/**
 * Instant (edge-shift) rollback via token. Redeploy-style rollback already
 * exists: POST /api/v1/deployments {deploymentId, redeploy:true}.
 * Instant rollback keeps the dashboard rule: OWNER/ADMIN token owner only.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await validateBearerToken(req.headers.get("authorization"));
    if (!checkScope(auth.scope, "FULL_ACCESS")) return NextResponse.json({ error: "Token scope insufficient: Requires FULL_ACCESS" }, { status: 403 });
    if (!auth.userId) return NextResponse.json({ error: "Instant rollback needs a user-owned token (OWNER/ADMIN)" }, { status: 403 });
    const body = await req.json();
    if (!body.deploymentId) return NextResponse.json({ error: "Missing deploymentId" }, { status: 400 });
    // Workspace guard before handing to the shared executor.
    const target = await db.deployment.findFirst({ where: { id: body.deploymentId, service: { environment: { project: { workspaceId: auth.workspaceId } } } }, select: { id: true } });
    if (!target) return NextResponse.json({ error: "Deployment not found" }, { status: 404 });
    const result = await executeInstantRollback(db, auth.userId, { deploymentId: body.deploymentId, serviceId: body.serviceId });
    return NextResponse.json({ rollback: result });
  } catch (err: any) { return apiError(err); }
}
