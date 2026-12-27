/**
 * Server-side plan-limit enforcement. Pricing-page limits are not display-only:
 * service/member/custom-domain creation all check the workspace's effective
 * plan (Free unless a paid subscription is active/trialing or a manual
 * plan applies; past_due stops services immediately — see pricing.ts).
 */
import { TRPCError } from "@trpc/server";
import type { PrismaClient } from "@prisma/client";
import { getSubscriptionPlan, limitReached, subscriptionAccess, type SubscriptionPlan } from "./pricing";

type Db = PrismaClient;

/**
 * Staff-owned workspaces (an OWNER who is an active SUPER_ADMIN/ADMIN
 * StaffMember) are unlimited by default: services, members and custom
 * domains are not plan-limited, whatever the recorded subscription says.
 * This is the founder/staff workspace default, not a purchasable plan.
 */
export const STAFF_UNLIMITED_PLAN: SubscriptionPlan = {
  ...getSubscriptionPlan("enterprise"),
  name: "Staff (unlimited)",
  maxServices: null,
  maxMembers: null,
  customDomains: true,
  supportLevel: "Staff",
};

export async function isStaffOwnedWorkspace(db: Db, workspaceId: string): Promise<boolean> {
  const owners = await db.workspaceMember.findMany({
    where: { workspaceId, role: "OWNER" },
        select: {
      user: {
            select: {
          suspendedAt: true,
          staffMember: {     select: { role: true, revokedAt: true } },
        },
      },
    },
  });
  return owners.some((owner) => {
    const staff = owner.user.staffMember;
    return Boolean(
      !owner.user.suspendedAt &&
        staff &&
        !staff.revokedAt &&
        (staff.role === "SUPER_ADMIN" || staff.role === "ADMIN")
    );
  });
}

export async function workspacePlan(db: Db, workspaceId: string): Promise<SubscriptionPlan> {
  if (await isStaffOwnedWorkspace(db, workspaceId)) return STAFF_UNLIMITED_PLAN;
  const ws = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      subscriptionPlanKey: true,
      subscriptionStatus: true,
      manualPlanKey: true,
      manualPlanExpiresAt: true,
      pastDueSince: true,
      graceEndsAt: true,
    },
  });
  if (!ws) throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
  return subscriptionAccess(ws).effectivePlan;
}

function upgrade(plan: SubscriptionPlan, what: string): TRPCError {
  return new TRPCError({
    code: "FORBIDDEN",
    message: `${what} limit reached on the ${plan.name} plan. Upgrade in Dashboard → Usage & Billing to add more.`,
  });
}

export async function assertServiceLimit(db: Db, workspaceId: string): Promise<void> {
  const plan = await workspacePlan(db, workspaceId);
  if (plan.maxServices === null) return;
  const count = await db.service.count({
    where: { deletedAt: null, environment: { project: { deletedAt: null, workspaceId } } },
  });
  if (limitReached(plan.maxServices, count)) throw upgrade(plan, "Service");
}

export async function assertMemberLimit(db: Db, workspaceId: string, includePendingInvites = false): Promise<void> {
  const plan = await workspacePlan(db, workspaceId);
  if (plan.maxMembers === null) return;
  const [members, invites] = await Promise.all([
    db.workspaceMember.count({ where: { workspaceId } }),
    includePendingInvites
      ? db.workspaceInvite.count({ where: { workspaceId, acceptedAt: null, expiresAt: { gt: new Date() } } })
      : Promise.resolve(0),
  ]);
  if (limitReached(plan.maxMembers, members + invites)) throw upgrade(plan, "Workspace member");
}

export async function assertCustomDomainsAllowed(db: Db, workspaceId: string): Promise<void> {
  const plan = await workspacePlan(db, workspaceId);
  if (!plan.customDomains) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Custom domains are not included on the ${plan.name} plan. Upgrade to Pro or higher in Dashboard → Usage & Billing.`,
    });
  }
}
