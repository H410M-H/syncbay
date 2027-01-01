import { NextRequest, NextResponse } from "next/server";
import { domainToASCII } from "node:url";
import { db } from "@/lib/db";
import { requireService, apiError } from "@/lib/api/service-access";
import { generateVerificationRecords, isValidHostname } from "@/lib/domain-service";
import { cloudflareApiClient } from "@/lib/tunnel/cloudflare-api";
import { registerServiceRouteAsync, removeServiceRouteAsync } from "@/lib/edge/service-registry";
import { resolveDomainUpstream } from "@/lib/edge/domain-upstream";
import { requestTunnelReload } from "@/lib/tunnel/tunnel-sync";
import { assertCustomDomainsAllowed } from "@/lib/billing/plan-limits";
import { classifyHostname } from "@/lib/domains/alias";

export const dynamic = "force-dynamic";
const pub = (d: any) => ({ id: d.id, hostname: d.hostname, status: d.status, isGenerated: d.isGenerated, verifiedAt: d.verifiedAt, verificationRecords: d.isGenerated || d.hostname.endsWith(".syncbay.app") ? null : generateVerificationRecords(d.hostname) });

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const r = await requireService(req, id);
    if ("error" in r) return r.error;
    const domains = await db.domain.findMany({ where: { serviceId: id }, orderBy: [{ isGenerated: "desc" }, { createdAt: "desc" }] });
    return NextResponse.json({ serviceId: id, domains: domains.map(pub) });
  } catch (err: any) { return apiError(err); }
}

/** Add custom domain or platform alias — same rules as dashboard domain.create. FULL_ACCESS. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const r = await requireService(req, id, "FULL_ACCESS");
    if ("error" in r) return r.error;
    const body = await req.json();
    const raw = String(body.hostname || "").toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
    let hostname: string;
    try { hostname = domainToASCII(raw) || raw; } catch { hostname = raw; }
    if (!isValidHostname(hostname)) return NextResponse.json({ error: "Invalid domain format" }, { status: 400 });
    const classified = classifyHostname(hostname);
    if (classified.kind === "invalid") return NextResponse.json({ error: classified.reason }, { status: 400 });

    if (classified.kind === "platform-alias") {
      const holder = await db.domain.findUnique({ where: { hostname } });
      if (holder && holder.serviceId !== id) return NextResponse.json({ error: `"${hostname}" is already used by another service` }, { status: 409 });
      const alias = holder
        ? await db.domain.update({ where: { id: holder.id }, data: { status: "ACTIVE", verifiedAt: holder.verifiedAt ?? new Date() } })
        : await db.domain.create({ data: { serviceId: id, hostname, isGenerated: false, status: "ACTIVE", verifiedAt: new Date() } });
      const upstream = await resolveDomainUpstream(r.service as any).catch(() => null);
      if (upstream) await registerServiceRouteAsync(alias.hostname, upstream.targetPort, upstream.status, upstream.upstreamUrl, upstream.isLocal).catch(() => null);
      await requestTunnelReload(`domain:${alias.hostname}:alias`).catch(() => null);
      return NextResponse.json({ domain: pub(alias), kind: "platform-alias" });
    }

    await assertCustomDomainsAllowed(db, r.service.environment.project.workspaceId);
    if (await db.domain.findUnique({ where: { hostname } })) return NextResponse.json({ error: `Hostname "${hostname}" is already associated with another service` }, { status: 409 });
    let cfRecord: any = null;
    if (cloudflareApiClient.isLiveApiConfigured || process.env.NODE_ENV !== "production") {
      try { cfRecord = await cloudflareApiClient.createCustomHostname({ hostname }); }
      catch (err: any) { return NextResponse.json({ error: `Cloudflare custom hostname could not be created: ${err.message}` }, { status: 502 }); }
    }
    const verification = generateVerificationRecords(hostname);
    const domain = await db.domain.create({ data: { serviceId: id, hostname, isGenerated: false, status: "PENDING", verificationTxt: verification.txtRecord, cfRecordId: cfRecord?.id ?? null, cfZoneId: cfRecord ? process.env.CLOUDFLARE_ZONE_ID || null : null } });
    return NextResponse.json({ domain: pub(domain), kind: "custom" });
  } catch (err: any) { return apiError(err); }
}

/** DELETE ?domainId= — FULL_ACCESS, mirrors dashboard delete. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const r = await requireService(req, id, "FULL_ACCESS");
    if ("error" in r) return r.error;
    const domainId = new URL(req.url).searchParams.get("domainId");
    if (!domainId) return NextResponse.json({ error: "Missing ?domainId=" }, { status: 400 });
    const domain = await db.domain.findFirst({ where: { id: domainId, serviceId: id } });
    if (!domain) return NextResponse.json({ error: "Domain not found" }, { status: 404 });
    if (domain.cfRecordId) await cloudflareApiClient.deleteCustomHostname(domain.cfRecordId).catch(() => null);
    await removeServiceRouteAsync(domain.hostname);
    await db.domain.delete({ where: { id: domainId } });
    await requestTunnelReload(`domain:${domain.hostname}:deleted`);
    return NextResponse.json({ deleted: domain.hostname });
  } catch (err: any) { return apiError(err); }
}
