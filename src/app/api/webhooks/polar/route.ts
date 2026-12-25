import { Prisma } from "@prisma/client";
import { webhooks } from "@polar-sh/sdk/2026-10";
import { NextResponse } from "next/server";
import { resolveCreditPack } from "@/lib/billing/polar-products";
import { db } from "@/lib/db";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const webhookSecret = process.env.POLAR_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    console.error("[polar-webhook] POLAR_WEBHOOK_SECRET is not configured.");
    return NextResponse.json(
      { error: "Polar webhooks are not configured" },
      { status: 503 }
    );
  }

  const rawBody = await req.text();
  const headers: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    headers[key] = value;
  });

  let event: Awaited<ReturnType<typeof webhooks.validateEvent>>;
  try {
    event = await webhooks.validateEvent(rawBody, headers, webhookSecret);
  } catch (error) {
    if (error instanceof webhooks.PolarWebhookVerificationError) {
      return NextResponse.json(
        { error: "Invalid webhook signature" },
        { status: 403 }
      );
    }
    if (error instanceof webhooks.PolarWebhookUnknownTypeError) {
      return NextResponse.json(
        { received: true, ignored: "unknown_event_type" },
        { status: 200 }
      );
    }
    console.error("[polar-webhook] Verification error:", error);
    return NextResponse.json(
      { error: "Webhook verification failed" },
      { status: 400 }
    );
  }

  if (event.type === "order.paid") {
    const order = event.data;
    const metadata = (order.metadata ?? {}) as Record<string, unknown>;

    const workspaceId =
      typeof metadata.syncbay_org_id === "string"
        ? metadata.syncbay_org_id
        : null;
    const userId =
      typeof metadata.syncbay_user_id === "string"
        ? metadata.syncbay_user_id
        : null;

    if (!workspaceId) {
      console.error(
        `[polar-webhook] order.paid ${order.id} missing syncbay_org_id metadata.`
      );
      return NextResponse.json(
        { received: true, ignored: "missing_workspace_id" },
        { status: 200 }
      );
    }

    // Derive exact credits strictly from server-side config using pack_key or product_id
    const pack = resolveCreditPack({
      packKey: metadata.pack_key,
      productId: order.product_id,
    });

    if (!pack) {
      console.error(
        `[polar-webhook] order.paid ${order.id} did not match a configured credit pack.`
      );
      return NextResponse.json(
        { received: true, ignored: "unknown_credit_pack" },
        { status: 200 }
      );
    }

    try {
      const result = await db.$transaction(async (tx) => {
        const existing = await tx.creditTransaction.findUnique({
          where: { polarOrderId: order.id },
          select: { id: true },
        });

        if (existing) {
          return { duplicate: true };
        }

        await tx.creditTransaction.create({
          data: {
            workspaceId,
            userId,
            polarOrderId: order.id,
            polarCheckoutId: order.checkout_id ?? null,
            packKey: pack.key,
            amountCents: order.total_amount ?? pack.priceCents,
            creditsAdded: pack.totalCredits,
            status: "COMPLETED",
          },
        });

        const workspace = await tx.workspace.findUnique({
          where: { id: workspaceId },
          select: { polarCustomerId: true },
        });

        if (!workspace) {
          throw new Error(`Workspace ${workspaceId} not found for order ${order.id}`);
        }

        // Keep creditBalance and legacy creditBalanceCents (1 credit = 1 cent) atomically in sync
        await tx.workspace.update({
          where: { id: workspaceId },
          data: {
            creditBalance: { increment: pack.totalCredits },
            creditBalanceCents: { increment: pack.totalCredits },
            ...(order.customer_id && !workspace.polarCustomerId
              ? { polarCustomerId: order.customer_id }
              : {}),
          },
        });

        return { duplicate: false };
      });

      return NextResponse.json(
        { received: true, duplicate: result.duplicate },
        { status: 200 }
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return NextResponse.json(
          { received: true, duplicate: true },
          { status: 200 }
        );
      }

      console.error("[polar-webhook] Failed to credit workspace balance:", error);
      return NextResponse.json(
        { error: "Failed to process order.paid" },
        { status: 500 }
      );
    }
  }

  if (event.type === "order.refunded") {
    const order = event.data;

    try {
      await db.$transaction(async (tx) => {
        const existing = await tx.creditTransaction.findUnique({
          where: { polarOrderId: order.id },
        });

        if (!existing || existing.status === "REFUNDED") {
          return;
        }

        await tx.creditTransaction.update({
          where: { id: existing.id },
          data: { status: "REFUNDED" },
        });

        await tx.workspace.update({
          where: { id: existing.workspaceId },
          data: {
            creditBalance: { decrement: existing.creditsAdded },
            creditBalanceCents: { decrement: existing.creditsAdded },
          },
        });
      });

      return NextResponse.json({ received: true }, { status: 200 });
    } catch (error) {
      console.error("[polar-webhook] Failed to process order.refunded:", error);
      return NextResponse.json(
        { error: "Failed to process order.refunded" },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({ received: true }, { status: 200 });
}
