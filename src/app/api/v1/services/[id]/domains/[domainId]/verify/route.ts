import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireService, apiError } from "@/lib/api/service-access";
import { generateVerificationRecords, verifyDomainDetailed } from "@/lib/domain-service";
import { registerServiceRouteAsync } from "@/lib/edge/service-registry";
import { resolveDomainUpstream } from "@/lib/edge/domain-upstream";
import { requestTunnelReload } from "@/lib/tunnel/tunnel-sync";

export const dynamic = "force-dynamic";

/** Trigger DNS/SSL verification — same flow as dashboard domain.verify. FULL_ACCESS. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; domainId: string }> }) {
  try {
    const { id, domainId } = await params;
    const r = await requireService(req, id, "FULL_ACCESS");
    if ("error" in r) return r.error;
    const domain = await db.domain.findFirst({ where: { id: domainId, serviceId: id }, include: { service: true } });
    if (!domain) return NextResponse.json({ error: "Domain not found" }, { status: 404 });
    const result = await verifyDomainDetailed(domain.id, { client: db });
    const updated = (await db.domain.findUnique({ where: { id: domain.id } })) ?? domain;
    if (result.status === "ACTIVE" && domain.service) {
      const upstream = await resolveDomainUpstream(domain.service);
      await registerServiceRouteAsync(domain.hostname, upstream.targetPort, upstream.status, upstream.upstreamUrl, upstream.isLocal);
      await requestTunnelReload(`domain:${domain.hostname}:active`);
    }
    return NextResponse.json({ domain: { id: updated.id, hostname: updated.hostname, status: result.status, sslStatus: result.cloudflare.sslStatus ?? (result.cloudflare.configured ? "pending" : "not_managed"), dns: result.dns, errors: result.errors, verificationRecords: updated.isGenerated ? null : generateVerificationRecords(updated.hostname) } });
  } catch (err: any) { return apiError(err); }
}
