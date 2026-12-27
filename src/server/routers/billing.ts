/**
 * Syncbay — Billing tRPC router (Polar subscriptions + credit packs).
 *
 * Polar is the subscription rail: plan checkout, the customer portal (saved
 * cards live only there) and cancel/resume all go through Polar. Stripe
 * subscription procedures are disabled; remaining Stripe card/top-up
 * procedures are dormant legacy pending quarantine/removal. No procedure
 * accepts card data. Every input schema is strict, so a request carrying
 * unexpected keys (e.g. a card number or CVC) is rejected outright.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import type { PrismaClient } from "@prisma/client";
import { createTRPCRouter, protectedProcedure } from "@/server/trpc";
import {
  BillingError,
  MAX_TOP_UP_CENTS,
  MIN_TOP_UP_CENTS,
  completeSetupIntent,
  createSetupIntent,
  createTopUp,
  deletePaymentMethod,
  listPaymentMethods,
  payInvoice,
  setDefaultPaymentMethod,
  syncTopUp,
} from "@/lib/billing/payment-engine";
import { StripeNotConfiguredError, getPublicStripeConfig, getStripe, requireStripe } from "@/lib/billing/stripe-client";
import { PolarNotConfiguredError, getPolarClient } from "@/lib/billing/polar";
import {
  getPolarProductIdForPlan,
  getPublicPolarPlanProducts,
} from "@/lib/billing/polar-plan-products";
import { isStaffOwnedWorkspace, STAFF_UNLIMITED_PLAN } from "@/lib/billing/plan-limits";
import { subscriptionAccess } from "@/lib/billing/pricing";
import { mergeInvoiceDisplayRows } from "@/lib/billing/invoice-display";
import {
  CREDIT_PACKS,
  getPolarProductIdForPack,
  getPublicCreditPacks,
} from "@/lib/billing/polar-products";

async function assertMember(db: PrismaClient, userId: string, workspaceId: string) {
  const member = await db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
  if (!member) throw new TRPCError({ code: "FORBIDDEN", message: "Not a member of this workspace" });
  return member;
}

/** Asserts the caller is an OWNER or ADMIN of the workspace. */
async function assertBillingAccess(db: PrismaClient, userId: string, workspaceId: string) {
  const member = await assertMember(db, userId, workspaceId);
  if (member.role !== "OWNER" && member.role !== "ADMIN") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only workspace owners and admins can manage payment methods and billing",
    });
  }
  return member;
}

/** Maps engine / Stripe errors to tRPC errors without leaking provider internals. */
function toTrpcError(err: unknown): TRPCError {
  if (err instanceof TRPCError) return err;
  if (err instanceof StripeNotConfiguredError) {
    return new TRPCError({ code: "PRECONDITION_FAILED", message: err.message });
  }
  if (err instanceof BillingError) {
    return new TRPCError({ code: err.code, message: err.message });
  }
  const e = err as { type?: string; message?: string; code?: string };
  if (e?.type === "StripeCardError") {
    return new TRPCError({ code: "BAD_REQUEST", message: e.message || "Your card was declined." });
  }
  if (e?.type === "StripeInvalidRequestError" && e.code === "resource_missing") {
    return new TRPCError({ code: "NOT_FOUND", message: "Payment object not found in Stripe" });
  }
  console.error("[billing] provider error:", e?.type, e?.code, e?.message);
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Payment provider error. Please try again." });
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toTrpcError(err);
  }
}

const workspaceInput = z.object({ workspaceId: z.string().min(1) }).strict();

const packKeySchema = z.enum(["starter_10", "builder_25", "scale_100"]);

function appUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.NEXTAUTH_URL ??
    "http://localhost:3000"
  ).replace(/\/$/, "");
}

/** End-user IP for Polar presentment currency/tax; undefined when unusable. */
function clientIp(headers: Headers): string | undefined {
  const raw =
    headers.get("cf-connecting-ip") ??
    headers.get("x-forwarded-for")?.split(",")[0] ??
    headers.get("x-real-ip") ??
    undefined;
  const ip = raw?.trim();
  if (!ip || ip.length > 45 || !/^[0-9a-fA-F.:]+$/.test(ip)) return undefined;
  return ip;
}

function polarTrpcError(err: unknown, context: string): TRPCError {
  if (err instanceof TRPCError) return err;
  if (err instanceof PolarNotConfiguredError) {
    return new TRPCError({ code: "PRECONDITION_FAILED", message: err.message });
  }
  console.error(`[billing.${context}] Polar error:`, err);
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Unable to reach Polar billing. Please try again.",
  });
}

async function resolveWorkspaceForUser(
  db: PrismaClient,
  userId: string,
  targetWorkspaceId?: string,
  requireBillingRole = false
) {
  if (targetWorkspaceId) {
    if (requireBillingRole) {
      await assertBillingAccess(db, userId, targetWorkspaceId);
    } else {
      await assertMember(db, userId, targetWorkspaceId);
    }
    const workspace = await db.workspace.findUnique({
      where: { id: targetWorkspaceId },
    });
    if (!workspace) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
    }
    return workspace;
  }

  const membership = await db.workspaceMember.findFirst({
    where: {
      userId,
      ...(requireBillingRole ? { role: { in: ["OWNER", "ADMIN"] } } : {}),
    },
    include: { workspace: true },
    orderBy: { joinedAt: "asc" },
  });

  if (!membership) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: requireBillingRole
        ? "No workspace with billing permissions found for this account"
        : "No workspace found for this account",
    });
  }

  return membership.workspace;
}

async function setPolarCancelAtPeriodEnd(
  db: PrismaClient,
  workspaceId: string,
  cancelAtPeriodEnd: boolean
) {
  const ws = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      polarSubscriptionId: true,
      stripeSubscriptionId: true,
      subscriptionCancelAtPeriodEnd: true,
    },
  });
  if (!ws?.polarSubscriptionId) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: ws?.stripeSubscriptionId
        ? "Stripe subscriptions are disabled; there is no Polar subscription to manage for this workspace."
        : "No Polar subscription found for this workspace.",
    });
  }
  if (ws.subscriptionCancelAtPeriodEnd !== cancelAtPeriodEnd) {
    try {
      await getPolarClient().subscriptions.update(ws.polarSubscriptionId, {
        cancel_at_period_end: cancelAtPeriodEnd,
      });
    } catch (err) {
      throw polarTrpcError(err, cancelAtPeriodEnd ? "cancelSubscription" : "resumeSubscription");
    }
    // Optimistic local mirror; subscription.canceled/uncanceled webhooks confirm.
    await db.workspace.update({
      where: { id: workspaceId },
      data: { subscriptionCancelAtPeriodEnd: cancelAtPeriodEnd },
    });
  }
  return {
    canceled: cancelAtPeriodEnd,
    cancelAtPeriodEnd,
    message: cancelAtPeriodEnd
      ? "Subscription will cancel at the end of the current billing period."
      : "Subscription resumed and will renew at the end of the current billing period.",
  };
}

export const billingRouter = createTRPCRouter({
  /** Returns the 3 hidden Polar.sh compute credit packs safe for frontend display. */
  getCreditPacks: protectedProcedure.query(() => {
    return getPublicCreditPacks();
  }),

  /** Returns current workspace credit balance and recent Polar CreditTransaction history. */
  getBalance: protectedProcedure
    .input(
      z
        .object({
          organizationId: z.string().min(1).optional(),
          workspaceId: z.string().min(1).optional(),
          limit: z.number().int().min(1).max(50).default(20),
        })
        .strict()
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const targetId = input?.workspaceId ?? input?.organizationId;
      const workspace = await resolveWorkspaceForUser(
        ctx.db,
        ctx.session.user.id,
        targetId,
        false
      );

      const transactions = await ctx.db.creditTransaction.findMany({
        where: { workspaceId: workspace.id },
        orderBy: { createdAt: "desc" },
        take: input?.limit ?? 20,
        select: {
          id: true,
          kind: true,
          polarOrderId: true,
          polarCheckoutId: true,
          packKey: true,
          planKey: true,
          billingInterval: true,
          amountCents: true,
          creditsAdded: true,
          status: true,
          createdAt: true,
        },
      });

      return {
        workspaceId: workspace.id,
        // creditBalanceCents is canonical; creditBalance kept as a legacy alias.
        creditBalance: workspace.creditBalanceCents,
        creditBalanceCents: workspace.creditBalanceCents,
        transactions,
      };
    }),

  /** Creates a private Polar.sh direct checkout session for a prepaid compute credit pack. */
  createTopUpCheckout: protectedProcedure
    .input(
      z
        .object({
          packKey: packKeySchema,
          organizationId: z.string().min(1).optional(),
          workspaceId: z.string().min(1).optional(),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      const targetId = input.workspaceId ?? input.organizationId;
      const workspace = await resolveWorkspaceForUser(
        ctx.db,
        ctx.session.user.id,
        targetId,
        true
      );

      const tier = CREDIT_PACKS[input.packKey];
      let productId: string;
      try {
        productId = getPolarProductIdForPack(input.packKey);
      } catch (err) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: err instanceof Error ? err.message : "Polar product ID is not configured",
        });
      }

      try {
        const polar = getPolarClient();
        const checkout = await polar.checkouts.create({
          products: [productId],
          external_customer_id: workspace.id,
          customer_email: ctx.session.user.email ?? undefined,
          customer_ip_address: clientIp(ctx.headers),
          success_url: `${appUrl()}/dashboard/billing?checkout=success&checkout_id={CHECKOUT_ID}`,
          metadata: {
            syncbay_user_id: ctx.session.user.id,
            syncbay_org_id: workspace.id,
            pack_key: tier.key,
            credits_to_grant: String(tier.totalCredits),
          },
        });

        return {
          checkoutUrl: checkout.url,
        };
      } catch (err) {
        if (err instanceof PolarNotConfiguredError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: err.message,
          });
        }
        console.error("[billing.createTopUpCheckout] Polar error:", err);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Unable to create Polar checkout session. Please try again.",
        });
      }
    }),

  /** Whether Stripe is configured, and the publishable key for Stripe Elements. */
  getConfig: protectedProcedure.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertMember(ctx.db, ctx.session.user.id, input.workspaceId);
    return getPublicStripeConfig();
  }),

  /** Saved cards, listed from Stripe (empty when Stripe is not configured). */
  listPaymentMethods: protectedProcedure.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertMember(ctx.db, ctx.session.user.id, input.workspaceId);
    const stripe = getStripe();
    if (!stripe) return [];
    return guard(() => listPaymentMethods(ctx.db, stripe, input.workspaceId));
  }),

  /** Step 1 of adding a card: a SetupIntent whose client secret feeds Stripe Elements. */
  createSetupIntent: protectedProcedure.input(workspaceInput).mutation(async ({ ctx, input }) => {
    await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
    return guard(() => createSetupIntent(ctx.db, requireStripe(), input.workspaceId, ctx.session.user.id));
  }),

  /** Step 2: after `stripe.confirmSetup()` succeeds in the browser, record the card Stripe saved. */
  confirmSetupIntent: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().min(1),
          setupIntentId: z.string().regex(/^seti_[A-Za-z0-9]+$/, "Invalid SetupIntent id"),
          setAsDefault: z.boolean().default(false),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      return guard(() =>
        completeSetupIntent(ctx.db, requireStripe(), {
          workspaceId: input.workspaceId,
          userId: ctx.session.user.id,
          setupIntentId: input.setupIntentId,
          setAsDefault: input.setAsDefault,
        })
      );
    }),

  setDefaultCard: protectedProcedure
    .input(z.object({ workspaceId: z.string().min(1), paymentMethodId: z.string().min(1) }).strict())
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      return guard(() =>
        setDefaultPaymentMethod(ctx.db, requireStripe(), input.workspaceId, ctx.session.user.id, input.paymentMethodId)
      );
    }),

  removeCard: protectedProcedure
    .input(z.object({ workspaceId: z.string().min(1), paymentMethodId: z.string().min(1) }).strict())
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      return guard(() =>
        deletePaymentMethod(ctx.db, requireStripe(), input.workspaceId, ctx.session.user.id, input.paymentMethodId)
      );
    }),

  /** Starts a prepaid credit top-up (PaymentIntent). Credits are granted once Stripe reports success. */
  createTopUp: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().min(1),
          amountCents: z.number().int().min(MIN_TOP_UP_CENTS).max(MAX_TOP_UP_CENTS),
          paymentMethodId: z.string().min(1).optional(),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      return guard(() =>
        createTopUp(ctx.db, requireStripe(), {
          workspaceId: input.workspaceId,
          userId: ctx.session.user.id,
          amountCents: input.amountCents,
          paymentMethodId: input.paymentMethodId,
        })
      );
    }),

  /** Re-reads a top-up's PaymentIntent from Stripe (after client-side confirmation). */
  syncTopUp: protectedProcedure
    .input(z.object({ workspaceId: z.string().min(1), invoiceId: z.string().min(1) }).strict())
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      return guard(() => syncTopUp(ctx.db, requireStripe(), input.workspaceId, input.invoiceId));
    }),

  /** Pays an issued monthly usage invoice through Stripe. */
  payInvoice: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().min(1),
          invoiceId: z.string().min(1),
          paymentMethodId: z.string().min(1).optional(),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      return guard(() =>
        payInvoice(ctx.db, requireStripe(), {
          workspaceId: input.workspaceId,
          userId: ctx.session.user.id,
          invoiceId: input.invoiceId,
          paymentMethodId: input.paymentMethodId,
        })
      );
    }),

  listInvoices: protectedProcedure.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertMember(ctx.db, ctx.session.user.id, input.workspaceId);
    const [invoices, transactions] = await Promise.all([
      ctx.db.invoice.findMany({
        where: { workspaceId: input.workspaceId },
        orderBy: { createdAt: "desc" },
      }),
      // Polar top-ups live in credit_transactions, not invoices — merge so a
      // successful Polar checkout shows as a PAID receipt instead of 0.
      ctx.db.creditTransaction.findMany({
        where: { workspaceId: input.workspaceId },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    return mergeInvoiceDisplayRows(invoices, transactions);
  }),

  // ── Subscription plans (Polar checkout / portal) ─────────────────────────

  /** Returns the workspace's current subscription plan and status. */
  getSubscription: protectedProcedure.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertMember(ctx.db, ctx.session.user.id, input.workspaceId);
    const ws = await ctx.db.workspace.findUnique({
      where: { id: input.workspaceId },
      select: {
        subscriptionPlanKey: true,
        subscriptionStatus: true,
        subscriptionCurrentPeriodEnd: true,
        subscriptionInterval: true,
        subscriptionCancelAtPeriodEnd: true,
        polarSubscriptionId: true,
        polarCustomerId: true,
        stripeSubscriptionId: true,
        manualPlanKey: true,
        manualPlanExpiresAt: true,
        pastDueSince: true,
        graceEndsAt: true,
      },
    });
    if (!ws) throw new TRPCError({ code: "NOT_FOUND" });
    const access = subscriptionAccess(ws);
    const staffOwnedUnlimited = await isStaffOwnedWorkspace(ctx.db, input.workspaceId);
    return {
      planKey: staffOwnedUnlimited ? STAFF_UNLIMITED_PLAN.key : access.effectivePlan.key,
      plan: staffOwnedUnlimited ? STAFF_UNLIMITED_PLAN : access.effectivePlan,
      retainedPlanKey: access.retainedPlanKey,
      servicesStopped: staffOwnedUnlimited ? false : access.servicesStopped,
      graceEndsAt: access.graceEndsAt,
      pastDueSince: ws.pastDueSince ?? null,
      status: ws.subscriptionStatus ?? null,
      interval: ws.subscriptionInterval ?? null,
      cancelAtPeriodEnd: ws.subscriptionCancelAtPeriodEnd,
      currentPeriodEnd: ws.subscriptionCurrentPeriodEnd ?? null,
      hasSubscription: !!ws.polarSubscriptionId || !!ws.stripeSubscriptionId,
      hasPolarSubscription: !!ws.polarSubscriptionId,
      // Portal needs a Polar customer; one exists after a Polar checkout
      // webhook records polarCustomerId (external id = workspaceId).
      portalAvailable: !!ws.polarCustomerId,
      staffOwnedUnlimited,
      // Public catalogue: prices/availability only, never product IDs.
      planProducts: getPublicPolarPlanProducts(),
    };
  }),

  /**
   * Creates a Polar checkout for a paid plan (monthly/annual). OWNER/ADMIN
   * only. Duplicate guard: a workspace with a live Polar subscription (or an
   * unexpired staff-assigned manual plan) cannot start a second one — plan
   * changes/cancellation go through Manage billing (Polar portal) or
   * cancel/resume below. external_customer_id is the workspaceId, so Polar
   * webhooks and the customer portal resolve to this workspace.
   */
  createPlanCheckout: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().min(1),
          plan: z.enum(["hobby", "pro", "max", "team"]),
          interval: z.enum(["monthly", "annual"]),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      const ws = await ctx.db.workspace.findUnique({
        where: { id: input.workspaceId },
        select: {
          polarSubscriptionId: true,
          subscriptionStatus: true,
          subscriptionPlanKey: true,
          manualPlanKey: true,
          manualPlanExpiresAt: true,
        },
      });
      if (!ws) throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
      if (
        ws.polarSubscriptionId &&
        (ws.subscriptionStatus === "active" ||
          ws.subscriptionStatus === "trialing" ||
          ws.subscriptionStatus === "past_due")
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            ws.subscriptionStatus === "past_due"
              ? "This workspace has a past-due Polar subscription. Update payment in Manage billing to restore it instead of subscribing again."
              : "This workspace already has a Polar subscription. Use Manage billing to change or cancel it instead of subscribing again.",
        });
      }
      if (
        ws.manualPlanKey &&
        ws.manualPlanKey !== "free" &&
        (!ws.manualPlanExpiresAt || ws.manualPlanExpiresAt > new Date())
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This workspace has a staff-assigned plan. Contact support to change it instead of subscribing again.",
        });
      }
      let productId: string;
      try {
        productId = getPolarProductIdForPlan(input.plan, input.interval);
      } catch (err) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: err instanceof Error ? err.message : "This plan is temporarily unavailable.",
        });
      }
      try {
        const checkout = await getPolarClient().checkouts.create({
          products: [productId],
          external_customer_id: input.workspaceId,
          customer_email: ctx.session.user.email ?? undefined,
          customer_ip_address: clientIp(ctx.headers),
          success_url: `${appUrl()}/dashboard/usage?checkout=success&plan=${input.plan}&interval=${input.interval}&checkout_id={CHECKOUT_ID}`,
          return_url: `${appUrl()}/pricing?plan=${input.plan}&interval=${input.interval}`,
          metadata: {
            syncbay_user_id: ctx.session.user.id,
            syncbay_org_id: input.workspaceId,
            syncbay_workspace_id: input.workspaceId,
            plan_key: input.plan,
            billing_interval: input.interval,
          },
        });
        return { url: checkout.url, checkoutUrl: checkout.url };
      } catch (err) {
        throw polarTrpcError(err, "createPlanCheckout");
      }
    }),

  /**
   * Polar customer portal session (Manage billing): saved cards, invoices,
   * plan changes and cancellation live in Polar, never in Syncbay.
   */
  createCustomerPortalSession: protectedProcedure
    .input(workspaceInput)
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      const ws = await ctx.db.workspace.findUnique({
        where: { id: input.workspaceId },
        select: { polarCustomerId: true, polarSubscriptionId: true },
      });
      if (!ws) throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
      if (!ws.polarCustomerId && !ws.polarSubscriptionId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No Polar billing account for this workspace yet. Subscribe to a plan first.",
        });
      }
      try {
        const session = await getPolarClient().customerSessions.create(
          ws.polarCustomerId
            ? {
                customer_id: ws.polarCustomerId,
                return_url: `${appUrl()}/dashboard/usage`,
              }
            : {
                external_customer_id: input.workspaceId,
                return_url: `${appUrl()}/dashboard/usage`,
              }
        );
        return { url: session.customer_portal_url };
      } catch (err) {
        throw polarTrpcError(err, "createCustomerPortalSession");
      }
    }),

  /** Cancels the Polar subscription at period end (plan kept until revoked). */
  cancelSubscription: protectedProcedure.input(workspaceInput).mutation(async ({ ctx, input }) => {
    await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
    return setPolarCancelAtPeriodEnd(ctx.db, input.workspaceId, true);
  }),

  /** Resumes a Polar subscription scheduled to cancel at period end. */
  resumeSubscription: protectedProcedure.input(workspaceInput).mutation(async ({ ctx, input }) => {
    await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
    return setPolarCancelAtPeriodEnd(ctx.db, input.workspaceId, false);
  }),

  /**
   * Disabled: Stripe subscriptions are not sold. Kept as a procedure so old
   * clients fail with a clear message instead of a missing-procedure error;
   * use createPlanCheckout (Polar).
   */
  createSubscriptionCheckout: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().min(1),
          planKey: z.enum(["hobby", "pro", "max", "team"]),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      await assertBillingAccess(ctx.db, ctx.session.user.id, input.workspaceId);
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Stripe subscriptions are disabled. Subscribe through Polar plan checkout instead.",
      });
    }),

  /** Billing overview (balance, default card, recent invoices). Members only. */
  getBillingSummary: protectedProcedure.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertMember(ctx.db, ctx.session.user.id, input.workspaceId);
    const workspace = await ctx.db.workspace.findUnique({
      where: { id: input.workspaceId },
      include: {
        paymentMethods: { orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] },
        invoices: { orderBy: { createdAt: "desc" }, take: 5 },
        creditTransactions: { orderBy: { createdAt: "desc" }, take: 5 },
      },
    });
    if (!workspace) throw new TRPCError({ code: "NOT_FOUND" });

    const stripe = getPublicStripeConfig();
    // Without Stripe there are no real saved cards; never surface legacy local rows.
    const cards = stripe.mode === "unconfigured" ? [] : workspace.paymentMethods.filter((pm) => !!pm.stripePaymentMethodId);
    const defaultCard = cards.find((pm) => pm.isDefault) || cards[0] || null;

    return {
      stripe,
      creditBalanceCents: workspace.creditBalanceCents,
      spendingCapCents: workspace.spendingCapCents,
      cardsCount: cards.length,
      defaultCard,
      recentInvoices: mergeInvoiceDisplayRows(workspace.invoices, workspace.creditTransactions).slice(0, 5),
      unpaidInvoicesCount: workspace.invoices.filter((inv) => inv.status === "OPEN" || inv.status === "PAST_DUE").length,
    };
  }),
});
