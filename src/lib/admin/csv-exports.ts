/**
 * Staff CSV exports (Phase 1): workspaces, invoices, credit transactions,
 * aggregated usage summary, staff audit events.
 *
 * Every entity is an explicit column allowlist — queries select only those
 * fields, never whole rows. Never exportable here: env values, DB connection
 * URLs, token hashes, OAuth tokens, password/TOTP fields, session/invite
 * tokens, cron headers/body, terminal data, logs, raw audit metadata, free
 * text notes/reasons, reporter PII, payment-method details. Newsletter
 * subscribers and abuse reports are excluded from v1 (PII, separate decision).
 * Polar order/subscription IDs appear only in the staff-finance credit export.
 */

import type { CsvValue } from "@/lib/csv";
import type { Permission } from "./permissions";

export const MAX_EXPORT_ROWS = 50_000;
export const MAX_EXPORT_BYTES = 10 * 1024 * 1024;
export const DEFAULT_RANGE_DAYS = 90;
export const MAX_RANGE_DAYS = 366;

export interface ExportRange {
  from: Date;
  to: Date;
}

/**
 * Parses ?from=&to= (ISO dates). Range-required entities default to the last
 * 90 days; others are unfiltered unless a bound is supplied. Returns an error
 * string for invalid input or a span over 366 days.
 */
export function parseExportRange(
  params: URLSearchParams,
  rangeRequired: boolean,
  now = new Date()
): { range: ExportRange | null } | { error: string } {
  const fromRaw = params.get("from");
  const toRaw = params.get("to");
  if (!fromRaw && !toRaw && !rangeRequired) return { range: null };
  const to = toRaw ? new Date(toRaw) : now;
  const from = fromRaw ? new Date(fromRaw) : new Date(to.getTime() - DEFAULT_RANGE_DAYS * 86_400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return { error: "from/to must be ISO 8601 dates." };
  }
  if (from > to) return { error: "from must be before to." };
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) {
    return { error: `Date range must be at most ${MAX_RANGE_DAYS} days.` };
  }
  return { range: { from, to } };
}

export class ExportTooLargeError extends Error {}

type Client = any;

export interface StaffCsvExport {
  permission: Permission;
  columns: readonly string[];
  rangeRequired: boolean;
  fetchRows: (db: Client, range: ExportRange | null) => Promise<CsvValue[][]>;
}

function createdAtWhere(range: ExportRange | null) {
  return range ? { createdAt: { gte: range.from, lt: range.to } } : {};
}

/** Throws ExportTooLargeError instead of silently truncating finance data. */
function capRows<T>(rows: T[]): T[] {
  if (rows.length > MAX_EXPORT_ROWS) {
    throw new ExportTooLargeError(
      `Export exceeds ${MAX_EXPORT_ROWS} rows. Narrow the date range and retry.`
    );
  }
  return rows;
}

export const STAFF_CSV_EXPORTS = {
  workspaces: {
    permission: "workspace.read",
    rangeRequired: false,
    columns: [
      "id", "name", "slug", "is_personal", "subscription_plan_key", "manual_plan_key",
      "subscription_status", "credit_balance_cents", "lifecycle_stage", "suspended_at",
      "member_count", "project_count", "created_at",
    ],
    fetchRows: async (db, range) => {
      const rows = await db.workspace.findMany({
        where: createdAtWhere(range),
        orderBy: { createdAt: "asc" },
        take: MAX_EXPORT_ROWS + 1,
        select: {
          id: true, name: true, slug: true, isPersonal: true, subscriptionPlanKey: true,
          manualPlanKey: true, subscriptionStatus: true, creditBalanceCents: true,
          lifecycleStage: true, suspendedAt: true, createdAt: true,
          _count: { select: { members: true, projects: true } },
        },
      });
      return capRows(rows).map((w: any) => [
        w.id, w.name, w.slug, w.isPersonal, w.subscriptionPlanKey, w.manualPlanKey,
        w.subscriptionStatus, w.creditBalanceCents, w.lifecycleStage, w.suspendedAt,
        w._count.members, w._count.projects, w.createdAt,
      ]);
    },
  },
  invoices: {
    permission: "billing.read",
    rangeRequired: false,
    columns: [
      "id", "workspace_id", "period_start", "period_end", "amount_cents",
      "infra_cost_cents", "credit_applied_cents", "status", "kind", "paid_at", "created_at",
    ],
    fetchRows: async (db, range) => {
      const rows = await db.invoice.findMany({
        where: createdAtWhere(range),
        orderBy: { createdAt: "asc" },
        take: MAX_EXPORT_ROWS + 1,
        select: {
          id: true, workspaceId: true, periodStart: true, periodEnd: true, amountCents: true,
          infraCostCents: true, creditAppliedCents: true, status: true, kind: true,
          paidAt: true, createdAt: true,
        },
      });
      return capRows(rows).map((i: any) => [
        i.id, i.workspaceId, i.periodStart, i.periodEnd, i.amountCents, i.infraCostCents,
        i.creditAppliedCents, i.status, i.kind, i.paidAt, i.createdAt,
      ]);
    },
  },
  "credit-transactions": {
    permission: "billing.read",
    rangeRequired: false,
    columns: [
      "id", "workspace_id", "kind", "plan_key", "pack_key", "billing_interval",
      "amount_cents", "credits_added", "refunded_credits", "status",
      "polar_order_id", "polar_subscription_id", "period_end", "created_at",
    ],
    fetchRows: async (db, range) => {
      const rows = await db.creditTransaction.findMany({
        where: createdAtWhere(range),
        orderBy: { createdAt: "asc" },
        take: MAX_EXPORT_ROWS + 1,
        select: {
          id: true, workspaceId: true, kind: true, planKey: true, packKey: true,
          billingInterval: true, amountCents: true, creditsAdded: true, refundedCredits: true,
          status: true, polarOrderId: true, polarSubscriptionId: true, periodEnd: true,
          createdAt: true,
        },
      });
      return capRows(rows).map((t: any) => [
        t.id, t.workspaceId, t.kind, t.planKey, t.packKey, t.billingInterval, t.amountCents,
        t.creditsAdded, t.refundedCredits, t.status, t.polarOrderId, t.polarSubscriptionId,
        t.periodEnd, t.createdAt,
      ]);
    },
  },
  "usage-summary": {
    permission: "billing.read",
    rangeRequired: true,
    columns: ["workspace_id", "resource_type", "quantity", "period_start", "period_end"],
    fetchRows: async (db, range) => {
      const rows = await db.usageRecord.groupBy({
        by: ["workspaceId", "resourceType"],
        where: range ? { periodStart: { gte: range.from, lt: range.to } } : {},
        _sum: { quantity: true },
        _min: { periodStart: true },
        _max: { periodEnd: true },
        orderBy: [{ workspaceId: "asc" }, { resourceType: "asc" }],
        take: MAX_EXPORT_ROWS + 1,
      });
      return capRows(rows).map((u: any) => [
        u.workspaceId, u.resourceType, u._sum.quantity, u._min.periodStart, u._max.periodEnd,
      ]);
    },
  },
  "staff-audit": {
    permission: "audit.read",
    rangeRequired: true,
    columns: [
      "id", "actor_user_id", "actor_role", "action", "permission", "outcome",
      "target_type", "target_id", "workspace_id", "created_at",
    ],
    fetchRows: async (db, range) => {
      const rows = await db.staffAuditEvent.findMany({
        where: createdAtWhere(range),
        orderBy: { createdAt: "asc" },
        take: MAX_EXPORT_ROWS + 1,
        select: {
          id: true, actorUserId: true, actorRole: true, action: true, permission: true,
          outcome: true, targetType: true, targetId: true, workspaceId: true, createdAt: true,
        },
      });
      return capRows(rows).map((e: any) => [
        e.id, e.actorUserId, e.actorRole, e.action, e.permission, e.outcome,
        e.targetType, e.targetId, e.workspaceId, e.createdAt,
      ]);
    },
  },
} as const satisfies Record<string, StaffCsvExport>;

export type StaffCsvEntity = keyof typeof STAFF_CSV_EXPORTS;

export function isStaffCsvEntity(value: string): value is StaffCsvEntity {
  return Object.prototype.hasOwnProperty.call(STAFF_CSV_EXPORTS, value);
}
