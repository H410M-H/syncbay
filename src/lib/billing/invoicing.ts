/**
 * Syncbay — monthly usage invoicing.
 *
 * `buildMonthlyInvoices(periodStart)` aggregates UsageRecord rows for one
 * calendar month (UTC) per workspace, prices them with the rate card,
 * applies prepaid/included credits, and records one USAGE invoice per
 * workspace. Polar is the only payment rail: plan subscriptions and
 * credit packs check out through Polar, and any usage remainder stays as
 * an OPEN local invoice collectable against future credits / staff review
 * — there is no card-on-file auto-charge (Stripe code was removed).
 *
 * Legacy usage-billing adjustment (option flag, OFF by default): when
 * `legacyAdjustment` is enabled (or env
 * `USAGE_BILLING_LEGACY_ADJUSTMENT=1`), workspaces from the Stripe era
 * (a recorded Stripe customer/subscription id) have the post-credit
 * remainder recorded as an adjustment instead of a receivable, so old
 * customers are not billed twice while migrating to Polar plans. The
 * adjustment is written into the invoice line items and the audit log;
 * new Polar-era workspaces are never adjusted.
 *
 * Idempotent: invoices are unique on (workspaceId, periodKey) and credits
 * are applied in the same transaction that creates the invoice.
 * Scheduled by `runMonthlyInvoicingIfDue()` from the 15-minute sweep cron
 * (src/app/api/cron/sweep/route.ts).
 */

import type { Invoice, PrismaClient } from "@prisma/client";
import { priceUsage, type PricedLine } from "./pricing";

export interface MonthlyInvoiceOutcome {
  workspaceId: string;
  invoiceId: string | null;
  status: "created" | "exists" | "skipped_zero";
  totalCents: number;
  creditAppliedCents: number;
  /** Legacy adjustment forgiven under the option flag (0 unless enabled). */
  adjustmentCents: number;
  amountDueCents: number;
}

export interface MonthlyInvoiceRun {
  periodKey: string;
  periodStart: Date;
  periodEnd: Date;
  legacyAdjustment: boolean;
  invoices: MonthlyInvoiceOutcome[];
}

export function monthBounds(periodStart: Date) {
  const start = new Date(Date.UTC(periodStart.getUTCFullYear(), periodStart.getUTCMonth(), 1));
  const end = new Date(Date.UTC(periodStart.getUTCFullYear(), periodStart.getUTCMonth() + 1, 1));
  const periodKey = `usage:${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`;
  return { start, end, periodKey };
}

async function defaultDb(): Promise<PrismaClient> {
  const { db } = await import("@/lib/db");
  return db as PrismaClient;
}

function isUniqueViolation(err: unknown) {
  return (err as { code?: string })?.code === "P2002";
}

/** Legacy-adjustment flag: explicit option wins, else the env flag. */
export function legacyUsageAdjustmentEnabled(options: { legacyAdjustment?: boolean } = {}): boolean {
  if (options.legacyAdjustment !== undefined) return options.legacyAdjustment;
  return process.env.USAGE_BILLING_LEGACY_ADJUSTMENT === "1";
}

export async function buildMonthlyInvoices(
  periodStart: Date,
  options: { db?: PrismaClient; workspaceIds?: string[]; legacyAdjustment?: boolean } = {}
): Promise<MonthlyInvoiceRun> {
  const db = options.db ?? (await defaultDb());
  const legacyAdjustment = legacyUsageAdjustmentEnabled(options);
  const { start, end, periodKey } = monthBounds(periodStart);

  const groups = await db.usageRecord.groupBy({
    by: ["workspaceId", "resourceType"],
    where: {
      periodStart: { gte: start, lt: end },
      ...(options.workspaceIds ? { workspaceId: { in: options.workspaceIds } } : {}),
    },
    _sum: { quantity: true },
  });

  const totalsByWorkspace = new Map<string, Record<string, number>>();
  for (const g of groups) {
    const totals = totalsByWorkspace.get(g.workspaceId) ?? {};
    totals[g.resourceType] = (totals[g.resourceType] ?? 0) + (g._sum.quantity ?? 0);
    totalsByWorkspace.set(g.workspaceId, totals);
  }

  const outcomes: MonthlyInvoiceOutcome[] = [];
  for (const [workspaceId, totals] of totalsByWorkspace) {
    const { lines, totalCents } = priceUsage(totals);
    if (totalCents <= 0) {
      outcomes.push({ workspaceId, invoiceId: null, status: "skipped_zero", totalCents: 0, creditAppliedCents: 0, adjustmentCents: 0, amountDueCents: 0 });
      continue;
    }

    let invoice: Invoice | null = await db.invoice.findUnique({ where: { workspaceId_periodKey: { workspaceId, periodKey } } });
    let status: MonthlyInvoiceOutcome["status"] = "exists";

    if (!invoice) {
      try {
        invoice = await db.$transaction(async (tx) => {
          const ws = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { creditBalanceCents: true, stripeCustomerId: true, stripeSubscriptionId: true } });
          if (!ws) throw new Error(`Workspace ${workspaceId} not found`);
          const creditAppliedCents = Math.max(0, Math.min(ws.creditBalanceCents, totalCents));
          if (creditAppliedCents > 0) {
            const debited = await tx.workspace.updateMany({
              where: { id: workspaceId, creditBalanceCents: { gte: creditAppliedCents } },
              data: { creditBalanceCents: { decrement: creditAppliedCents } },
            });
            if (debited.count !== 1) throw new Error("Credit balance changed concurrently; retry");
          }
          const isLegacyCustomer = Boolean(ws.stripeCustomerId || ws.stripeSubscriptionId);
          const adjustmentCents = legacyAdjustment && isLegacyCustomer ? totalCents - creditAppliedCents : 0;
          const amountCents = totalCents - creditAppliedCents - adjustmentCents;
          const created = await tx.invoice.create({
            data: {
              workspaceId,
              kind: "USAGE",
              periodKey,
              periodStart: start,
              periodEnd: end,
              infraCostCents: totalCents,
              creditAppliedCents,
              amountCents,
              lineItems: [
                ...lines,
                ...(adjustmentCents > 0
                  ? [{ resourceType: "LEGACY_ADJUSTMENT", label: "Legacy usage-billing adjustment (old customer, option flag)", quantity: 1, unit: "adjustment", amountCents: -adjustmentCents }]
                  : []),
              ] as unknown as object,
              description: `Usage for ${periodKey.replace("usage:", "")}`,
              status: amountCents === 0 ? "PAID" : "OPEN",
              paidAt: amountCents === 0 ? new Date() : null,
            },
          });
          await tx.auditLogEntry.create({
            data: {
              workspaceId,
              actorUserId: null,
              action: "billing.usage_invoice_created",
              metadata: { invoiceId: created.id, periodKey, totalCents, creditAppliedCents, adjustmentCents, amountCents, legacyAdjustment },
            },
          });
          return created;
        });
        status = "created";
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        invoice = await db.invoice.findUnique({ where: { workspaceId_periodKey: { workspaceId, periodKey } } });
      }
    }
    if (!invoice) continue;

    const outcome: MonthlyInvoiceOutcome = {
      workspaceId,
      invoiceId: invoice.id,
      status,
      totalCents: invoice.infraCostCents,
      creditAppliedCents: invoice.creditAppliedCents,
      adjustmentCents: Math.max(0, invoice.infraCostCents - invoice.creditAppliedCents - invoice.amountCents),
      amountDueCents: invoice.amountCents,
    };

    outcomes.push(outcome);
  }

  return { periodKey, periodStart: start, periodEnd: end, legacyAdjustment, invoices: outcomes };
}

/** Invoicing for the previous month runs on day 1 (UTC) from this hour on, after the last hour's usage is written. */
const MONTHLY_INVOICE_START_HOUR_UTC = 2;

/**
 * Cron entry point: on days 1–7 of each month (UTC, from 02:00) builds the
 * previous month's invoices. Days 2–7 act as a catch-up in case the cron was
 * down on the 1st. Every run is idempotent — existing invoices are skipped.
 * Any other time it is a no-op.
 */
export async function runMonthlyInvoicingIfDue(now = new Date(), options: Parameters<typeof buildMonthlyInvoices>[1] = {}) {
  const day = now.getUTCDate();
  const hour = now.getUTCHours();
  if (day < 1 || day > 7 || hour < MONTHLY_INVOICE_START_HOUR_UTC) {
    return { due: false as const };
  }
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const run = await buildMonthlyInvoices(previousMonth, options);
  return {
    due: true as const,
    catchUp: day > 1,
    periodKey: run.periodKey,
    legacyAdjustment: run.legacyAdjustment,
    created: run.invoices.filter((i) => i.status === "created").length,
    existing: run.invoices.filter((i) => i.status === "exists").length,
    adjusted: run.invoices.filter((i) => i.adjustmentCents > 0).length,
  };
}
