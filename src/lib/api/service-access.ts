import { db } from "@/lib/db";
import { validateBearerToken, checkScope, type AuthorizedApiContext } from "@/lib/api/auth-token";
import { NextResponse } from "next/server";

/** Token-API service access: service must belong to the token's workspace. */
export async function requireService(req: Request, serviceId: string, scope: "READ_ONLY" | "DEPLOY_ONLY" | "FULL_ACCESS" = "READ_ONLY") {
  const auth = await validateBearerToken(req.headers.get("authorization"));
  if (!checkScope(auth.scope, scope)) {
    return { error: NextResponse.json({ error: `Token scope insufficient: Requires ${scope}` }, { status: 403 }) } as const;
  }
  const service = await db.service.findFirst({
    where: { id: serviceId, deletedAt: null, environment: { project: { workspaceId: auth.workspaceId } } },
    include: { environment: { include: { project: { select: { id: true, workspaceId: true } } } } },
  });
  if (!service) return { error: NextResponse.json({ error: "Service not found" }, { status: 404 }) } as const;
  return { auth: auth as AuthorizedApiContext, service } as const;
}

export function apiError(err: any) {
  const msg = String(err?.message || err);
  const status = msg.includes("token") ? 401 : msg.includes("not found") ? 404 : 400;
  return NextResponse.json({ error: msg }, { status });
}
