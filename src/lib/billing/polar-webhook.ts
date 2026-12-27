import { resolveCreditPack } from "./polar-products";

/** Minimal DB surface used by Polar order processing (Prisma client satisfies it). */
export interface PolarWebhookDb {
  $transaction<T>(fn: (tx: PolarWebhookTx) => Promise<T>): Promise<T>;
}
interface PolarWebhookTx {
  creditTransaction: {
    findUnique(args: unknown): Promise<{
      id: string;
      workspaceId: string;
      creditsAdded: number;
      status: string;
    } | null>;
    create(args: unknown): Promise<unknown>;
    update(args: unknown): Promise<unknown>;
  };
  workspace: {
    findUnique(args: unknown): Promise<{ polarCustomerId: string | null } | null>;
    update(args: unknown): Promise<unknown>;
  };
}

export interface PolarOrderLike {
  id: string;
  product_id?: string | null;
  checkout_id?: string | null;
  customer_id?: string | null;
  total_amount?: number | null;
  metadata?: Record<string, unknown> | null;
}

export type PolarPaidResult =
  | { status: "credited"; duplicate: false; credits: number }
  | { status: "duplicate"; duplicate: true }
  | { status: "ignored"; reason: "missing_workspace_id" | "unknown_credit_pack" };

/**
 * Grants credits for a verified order.paid event exactly once.
 * Idempotent by Polar order id (unique credit_transactions.polarOrderId);
 * credits derive only from server-side pack config, never webhook amounts.
 */
export async function processPolarOrderPaid(
  db: PolarWebhookDb,
  order: PolarOrderLike
): Promise<PolarPaidResult> {
  const metadata = order.metadata ?? {};
  const workspaceId =
    typeof metadata.syncbay_org_id === "string" ? metadata.syncbay_org_id : null;
  const userId =
    typeof metadata.syncbay_user_id === "string" ? metadata.syncbay_user_id : null;
  if (!workspaceId) return { status: "ignored", reason: "missing_workspace_id" };

  const pack = resolveCreditPack({
    packKey: metadata.pack_key,
    productId: order.product_id,
  });
  if (!pack) return { status: "ignored", reason: "unknown_credit_pack" };

  return db.$transaction(async (tx) => {
    const existing = await tx.creditTransaction.findUnique({
      where: { polarOrderId: order.id },
      select: { id: true },
    });
    if (existing) return { status: "duplicate", duplicate: true } as const;

    const workspace = await tx.workspace.findUnique({
      where: { id: workspaceId },
      select: { polarCustomerId: true },
    });
    if (!workspace) {
      throw new Error(`Workspace ${workspaceId} not found for order ${order.id}`);
    }

    await tx.creditTransaction.create({
      data: {
        workspaceId,
        userId,
        kind: "TOPUP",
        idempotencyKey: `polar-order:${order.id}`,
        polarOrderId: order.id,
        polarCheckoutId: order.checkout_id ?? null,
        packKey: pack.key,
        amountCents: order.total_amount ?? pack.priceCents,
        creditsAdded: pack.totalCredits,
        status: "COMPLETED",
      },
    });
    await tx.workspace.update({
      where: { id: workspaceId },
      data: {
        // creditBalanceCents is canonical; creditBalance is a legacy mirror.
        creditBalanceCents: { increment: pack.totalCredits },
        ...(order.customer_id && !workspace.polarCustomerId
          ? { polarCustomerId: order.customer_id }
          : {}),
      },
    });
    return { status: "credited", duplicate: false, credits: pack.totalCredits } as const;
  });
}

/** Reverses a credited order on order.refunded, exactly once. */
export async function processPolarOrderRefunded(
  db: PolarWebhookDb,
  order: Pick<PolarOrderLike, "id">
): Promise<{ status: "refunded" | "ignored" }> {
  return db.$transaction(async (tx) => {
    const existing = await tx.creditTransaction.findUnique({
      where: { polarOrderId: order.id },
    });
    if (!existing || existing.status === "REFUNDED") {
      return { status: "ignored" } as const;
    }
    await tx.creditTransaction.update({
      where: { id: existing.id },
      data: { status: "REFUNDED" },
    });
    await tx.workspace.update({
      where: { id: existing.workspaceId },
      data: { creditBalanceCents: { decrement: existing.creditsAdded } },
    });
    return { status: "refunded" } as const;
  });
}
