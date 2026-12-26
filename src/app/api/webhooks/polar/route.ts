import { Prisma } from "@prisma/client";
import { webhooks } from "@polar-sh/sdk/2026-10";
import { NextResponse } from "next/server";
import {
  processPolarOrderPaid,
  processPolarOrderRefunded,
  type PolarWebhookDb,
} from "@/lib/billing/polar-webhook";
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

  const polarDb = db as unknown as PolarWebhookDb;

  if (event.type === "order.paid") {
    try {
      const result = await processPolarOrderPaid(polarDb, event.data);
      if (result.status === "ignored") {
        console.error(`[polar-webhook] order.paid ${event.data.id} ignored: ${result.reason}`);
        return NextResponse.json({ received: true, ignored: result.reason }, { status: 200 });
      }
      return NextResponse.json({ received: true, duplicate: result.duplicate }, { status: 200 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return NextResponse.json({ received: true, duplicate: true }, { status: 200 });
      }
      console.error("[polar-webhook] Failed to credit workspace balance:", error);
      return NextResponse.json({ error: "Failed to process order.paid" }, { status: 500 });
    }
  }

  if (event.type === "order.refunded") {
    try {
      await processPolarOrderRefunded(polarDb, event.data);
      return NextResponse.json({ received: true }, { status: 200 });
    } catch (error) {
      console.error("[polar-webhook] Failed to process order.refunded:", error);
      return NextResponse.json({ error: "Failed to process order.refunded" }, { status: 500 });
    }
  }

  return NextResponse.json({ received: true }, { status: 200 });
}
