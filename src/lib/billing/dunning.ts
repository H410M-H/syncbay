/**
 * Daily past-due dunning for Polar plan subscriptions.
 *
 * Policy (see pricing.ts `subscriptionAccess`): when a subscription goes
 * `past_due`, services stop immediately and paid limits no longer apply.
 * The paid plan is retained for a 10-day grace (`graceEndsAt`) so paying
 * within grace restores the same plan. This job, run daily:
 *
 *  1. re-pauses every service in a past-due workspace (idempotent; catches
 *     services started before the failure or unpaused by hand),
 *  2. emails workspace owners/admins once per UTC day during grace via the
 *     existing billing-alert email (`pastDueLastNotifiedAt` is the marker),
 *  3. after grace, downgrades the workspace to Free (plan/status cleared,
 *     services stay paused — the owner resumes what Free allows) and sends
 *     a final notice.
 *
 * Workspaces with an unexpired staff-assigned manual plan are skipped:
 * `subscriptionAccess` honours the manual plan, so nothing is stopped.
 * Staff-owned unlimited workspaces are likewise never dunned.
 *
 * Scheduled daily by EventBridge Scheduler hitting
 * `GET /api/cron/dunning` (see docs/operations/aws-free-tier.md), and also
 * invoked from the 15-minute sweep so a missing scheduler cannot silently
 * disable dunning — the once-per-day marker makes repeat runs no-ops.
 */

import { getSubscriptionPlan, planPriceCents, subscriptionAccess, type BillingInterval } from "./pricing";
import { isStaffOwnedWorkspace } from "./plan-limits";

type Client = any;

export interface DunningOutcome {
  workspaceId: string;
  slug: string;
  action: "notified" | "already_notified_today" | "downgraded" | "skipped_manual_plan" | "skipped_staff_owned" | "error";
  servicesPaused: number;
  error?: string;
}

export interface DunningRun {
  at: string;
  checked: number;
  notified: number;
  downgraded: number;
  outcomes: DunningOutcome[];
}

export interface DunningDeps {
  db?: Client;
  /** Injectable for tests; defaults to the real pause path. */
  pauseServices?: (workspaceId: string, client: Client) => Promise<{ stopped: string[]; failed: unknown[] }>;
  /** Injectable for tests; defaults to EmailService.sendBillingAlert. */
  sendEmail?: (params: { to: string[]; amount: string; invoiceUrl: string; description: string; date: string }) => Promise<unknown>;
  now?: Date;
}

async function defaultDb(): Promise<Client> {
  const { db } = await import("@/lib/db");
  return db;
}

function appUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "https://www.syncbay.app").replace(/\/$/, "");
}

function sameUtcDay(a: Date, b: Date): boolean {
  return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate();
}

export async function runPastDueDunning(deps: DunningDeps = {}): Promise<DunningRun> {
  const db = deps.db ?? (await defaultDb());
  const now = deps.now ?? new Date();
  const pauseServices =
    deps.pauseServices ??
    (async (workspaceId: string, client: Client) => {
      const { pauseWorkspaceServices } = await import("@/lib/admin/enforcement");
      return pauseWorkspaceServices(workspaceId, client);
    });
  const sendEmail =
    deps.sendEmail ??
    (async (params: { to: string[]; amount: string; invoiceUrl: string; description: string; date: string }) => {
      const { EmailService } = await import("@/lib/email/service");
      return EmailService.sendBillingAlert(params);
    });

  const workspaces = await db.workspace.findMany({
    where: { subscriptionStatus: "past_due" },
    select: {
      id: true,
      slug: true,
      name: true,
      subscriptionPlanKey: true,
      subscriptionStatus: true,
      subscriptionInterval: true,
      manualPlanKey: true,
      manualPlanExpiresAt: true,
      pastDueSince: true,
      graceEndsAt: true,
      pastDueLastNotifiedAt: true,
      members: {
        where: { role: { in: ["OWNER", "ADMIN"] } },
        select: { user: { select: { email: true } } },
      },
    },
  });

  const outcomes: DunningOutcome[] = [];
  for (const ws of workspaces) {
    const base = { workspaceId: ws.id, slug: ws.slug, servicesPaused: 0 };
    try {
      const access = subscriptionAccess(ws, now);
      if (!access.servicesStopped) {
        outcomes.push({ ...base, action: "skipped_manual_plan" });
        continue;
      }
      if (await isStaffOwnedWorkspace(db, ws.id).catch(() => false)) {
        outcomes.push({ ...base, action: "skipped_staff_owned" });
        continue;
      }

      // Services stay stopped for the whole grace (and after downgrade).
      const paused = await pauseServices(ws.id, db);
      base.servicesPaused = paused.stopped.length;

      const recipients = [...new Set((ws.members ?? []).map((m: any) => m.user?.email).filter(Boolean))] as string[];
      const plan = getSubscriptionPlan(access.retainedPlanKey);
      const interval = (ws.subscriptionInterval === "annual" ? "annual" : "monthly") as BillingInterval;
      const priceCents = planPriceCents(plan, interval) ?? 0;
      const graceEndsAt = access.graceEndsAt;

      if (access.downgradeDue) {
        await db.workspace.update({
          where: { id: ws.id },
          data: {
            subscriptionPlanKey: "free",
            subscriptionStatus: "canceled",
            subscriptionInterval: null,
            subscriptionCancelAtPeriodEnd: false,
            pastDueSince: null,
            graceEndsAt: null,
            pastDueLastNotifiedAt: null,
          },
        });
        await db.auditLogEntry
          .create({
            data: {
              workspaceId: ws.id,
              actorUserId: null,
              action: "billing.past_due_downgraded",
              metadata: { by: "Syncbay dunning", retainedPlanKey: access.retainedPlanKey, graceEndsAt: graceEndsAt?.toISOString() ?? null },
            },
          })
          .catch(() => null);
        if (recipients.length) {
          await sendEmail({
            to: recipients,
            amount: `$${(priceCents / 100).toFixed(2)}`,
            invoiceUrl: `${appUrl()}/dashboard/usage`,
            description: `Your ${plan.name} plan payment failed and the 10-day grace period has ended, so workspace ${ws.slug} has been downgraded to Free. Services remain paused; resubscribe in Dashboard → Usage & Billing (Manage billing via Polar) to restore paid limits.`,
            date: now.toISOString().slice(0, 10),
          }).catch((err: Error) => console.error("[dunning] final notice failed", ws.slug, err.message));
        }
        outcomes.push({ ...base, action: "downgraded" });
        continue;
      }

      if (ws.pastDueLastNotifiedAt && sameUtcDay(new Date(ws.pastDueLastNotifiedAt), now)) {
        outcomes.push({ ...base, action: "already_notified_today" });
        continue;
      }
      if (recipients.length) {
        await sendEmail({
          to: recipients,
          amount: `$${(priceCents / 100).toFixed(2)}`,
          invoiceUrl: `${appUrl()}/dashboard/usage`,
          description: `Payment for your ${plan.name} plan (${interval}) failed. Services in workspace ${ws.slug} are stopped and paid limits no longer apply. Update your payment method in Manage billing (Polar) by ${graceEndsAt ? graceEndsAt.toISOString().slice(0, 10) : "the end of the 10-day grace period"} to restore your plan; after that the workspace downgrades to Free.`,
          date: graceEndsAt ? graceEndsAt.toISOString().slice(0, 10) : now.toISOString().slice(0, 10),
        });
      }
      // Marker is set even with no recipients so a broken member list does
      // not spin; the banner in the dashboard still shows the grace state.
      await db.workspace.update({ where: { id: ws.id }, data: { pastDueLastNotifiedAt: now } });
      await db.auditLogEntry
        .create({
          data: {
            workspaceId: ws.id,
            actorUserId: null,
            action: "billing.past_due_notified",
            metadata: { by: "Syncbay dunning", retainedPlanKey: access.retainedPlanKey, graceEndsAt: graceEndsAt?.toISOString() ?? null, recipients: recipients.length },
          },
        })
        .catch(() => null);
      outcomes.push({ ...base, action: "notified" });
    } catch (err) {
      outcomes.push({ ...base, action: "error", error: (err as Error)?.message || String(err) });
    }
  }

  return {
    at: now.toISOString(),
    checked: workspaces.length,
    notified: outcomes.filter((o) => o.action === "notified").length,
    downgraded: outcomes.filter((o) => o.action === "downgraded").length,
    outcomes,
  };
}
