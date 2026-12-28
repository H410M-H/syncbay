import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { auth } from "@/lib/auth";
import { toCsv } from "@/lib/csv";
import { can } from "@/lib/admin/permissions";
import { getStaffIdentity, recordStaffEvent } from "@/lib/admin/staff";
import {
  ExportTooLargeError,
  MAX_EXPORT_BYTES,
  STAFF_CSV_EXPORTS,
  isStaffCsvEntity,
  parseExportRange,
} from "@/lib/admin/csv-exports";
import { createRateLimiter } from "@/lib/newsletter-core";

export const dynamic = "force-dynamic";

// 30 exports/hour per staff user, in-process limiter shared with other
// intake endpoints (createRateLimiter is a generic sliding-window helper).
const rateLimited = createRateLimiter(30, 60 * 60 * 1000);

/**
 * GET /api/admin/exports/:entity?from=&to= — staff CSV download.
 * Authenticated response only: no signed/public URLs, nothing stored.
 * Non-staff get 404 (console existence not confirmed), staff without the
 * entity permission get 403 plus a DENIED audit row, every export is audited.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ entity: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const identity = await getStaffIdentity(session.user.id);
  if (!identity) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { entity } = await params;
  if (!isStaffCsvEntity(entity)) {
    return NextResponse.json({ error: "Unknown export entity." }, { status: 404 });
  }
  const definition = STAFF_CSV_EXPORTS[entity];
  const actor = { userId: identity.userId, role: identity.role };
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null;
  const userAgent = req.headers.get("user-agent");
  const auditBase = {
    permission: definition.permission,
    targetType: "csv_export",
    targetId: entity,
    ip,
    userAgent,
  };

  if (!can(identity.role, definition.permission)) {
    await recordStaffEvent(actor, { ...auditBase, action: `denied:csv_export.${entity}`, outcome: "DENIED" });
    return NextResponse.json(
      { error: `Your role (${identity.role}) does not allow ${definition.permission}.` },
      { status: 403 }
    );
  }
  if (rateLimited(identity.userId)) {
    await recordStaffEvent(actor, { ...auditBase, action: `csv_export.${entity}`, outcome: "FAILED", metadata: { reason: "rate_limited" } });
    return NextResponse.json(
      { error: "Export rate limit reached (30/hour). Retry later." },
      { status: 429, headers: { "Retry-After": "3600" } }
    );
  }

  const parsed = parseExportRange(req.nextUrl.searchParams, definition.rangeRequired);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

  try {
    const rows = await definition.fetchRows(db, parsed.range);
    const csv = toCsv(definition.columns, rows);
    if (new TextEncoder().encode(csv).byteLength > MAX_EXPORT_BYTES) {
      throw new ExportTooLargeError("Export exceeds 10 MB. Narrow the date range and retry.");
    }
    await recordStaffEvent(actor, {
      ...auditBase,
      action: `csv_export.${entity}`,
      outcome: "ALLOWED",
      metadata: {
        rowCount: rows.length,
        from: parsed.range?.from.toISOString() ?? null,
        to: parsed.range?.to.toISOString() ?? null,
      },
    });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, (c) => (c === "T" ? "-" : ""));
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="syncbay-${entity}-staff-${stamp}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ExportTooLargeError) {
      await recordStaffEvent(actor, { ...auditBase, action: `csv_export.${entity}`, outcome: "FAILED", metadata: { reason: "too_large" } });
      return NextResponse.json({ error: err.message }, { status: 413 });
    }
    await recordStaffEvent(actor, { ...auditBase, action: `csv_export.${entity}`, outcome: "FAILED", metadata: { reason: "error" } });
    console.error("[csv-export] failed", entity, (err as Error)?.message);
    return NextResponse.json({ error: "Export failed." }, { status: 500 });
  }
}
