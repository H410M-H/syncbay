/**
 * Newsletter subscriber storage. This stores addresses for future product
 * update emails; it does not send email. Dedupe is by normalized email
 * (unique column). Re-subscribing after an unsubscribe reactivates the row
 * and rotates the unsubscribe token hash.
 */

import { db } from "@/lib/db";
import {
  generateUnsubscribeToken,
  hashUnsubscribeToken,
  type NewsletterSource,
} from "@/lib/newsletter-core";

export type SubscribeResult = {
  status: "subscribed" | "already_subscribed" | "resubscribed";
};

export async function subscribeToNewsletter(
  email: string,
  source: NewsletterSource,
): Promise<SubscribeResult> {
  const existing = await db.newsletterSubscriber.findUnique({
    where: { email },
    select: { id: true, status: true },
  });

  if (existing?.status === "SUBSCRIBED") {
    return { status: "already_subscribed" };
  }

  const unsubscribeTokenHash = hashUnsubscribeToken(generateUnsubscribeToken());
  const now = new Date();

  if (existing) {
    await db.newsletterSubscriber.update({
      where: { id: existing.id },
      data: {
        status: "SUBSCRIBED",
        source,
        unsubscribeTokenHash,
        subscribedAt: now,
        unsubscribedAt: null,
      },
    });
    return { status: "resubscribed" };
  }

  try {
    await db.newsletterSubscriber.create({
      data: { email, source, unsubscribeTokenHash, subscribedAt: now },
    });
  } catch (err) {
    // Unique violation: a concurrent subscribe won the race; that is a
    // successful dedupe, not an error for the visitor.
    if ((err as { code?: string })?.code === "P2002") {
      return { status: "already_subscribed" };
    }
    throw err;
  }
  return { status: "subscribed" };
}

export type UnsubscribeResult = { status: "unsubscribed" | "not_found" };

export async function unsubscribeByToken(
  token: string,
): Promise<UnsubscribeResult> {
  const unsubscribeTokenHash = hashUnsubscribeToken(token);
  const existing = await db.newsletterSubscriber.findUnique({
    where: { unsubscribeTokenHash },
    select: { id: true, status: true },
  });
  if (!existing) return { status: "not_found" };
  if (existing.status !== "UNSUBSCRIBED") {
    await db.newsletterSubscriber.update({
      where: { id: existing.id },
      data: { status: "UNSUBSCRIBED", unsubscribedAt: new Date() },
    });
  }
  // Idempotent: clicking the same link twice still reports success.
  return { status: "unsubscribed" };
}
