import { Prisma } from "@prisma/client";
import { webhooks } from "@polar-sh/sdk/2026-10";
import { NextResponse } from "next/server";
import {
  processPolarWebhookEvent,
  type PolarWebhookDb,
  type PolarWebhookEventLike,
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

  const webhookId = headers["webhook-id"];
  if (!webhookId) {
    return NextResponse.json({ error: "Missing webhook-id" }, { status: 400 });
  }

  try {
    const result = await processPolarWebhookEvent(db as unknown as PolarWebhookDb, {
      id: webhookId,
      type: event.type,
      data: event.data,
    } as unknown as PolarWebhookEventLike);
    if (result.status === "in_progress") {
      // Another delivery is processing this event; ask Polar to retry.
      return NextResponse.json({ error: "Event in progress" }, { status: 503 });
    }
    return NextResponse.json(
      {
        received: true,
        duplicate: result.status === "duplicate",
        ...(result.status === "ignored" ? { ignored: true } : {}),
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ received: true, duplicate: true }, { status: 200 });
    }
    // Includes unknown plan products: 500 so Polar retries after config fix.
    console.error(`[polar-webhook] Failed to process ${event.type}:`, error);
    return NextResponse.json(
      { error: `Failed to process ${event.type}` },
      { status: 500 }
    );
  }
}
