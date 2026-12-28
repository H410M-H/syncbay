import { NextRequest, NextResponse } from "next/server";
import { subscribeToNewsletter } from "@/lib/newsletter";
import {
  createRateLimiter,
  isNewsletterSource,
  normalizeNewsletterEmail,
} from "@/lib/newsletter-core";

export const dynamic = "force-dynamic";

// 5 subscribe attempts per IP per hour (per instance).
const rateLimited = createRateLimiter(5, 60 * 60 * 1000);

/**
 * Public newsletter subscribe endpoint (no login). Stores the address for
 * future product update emails; sends no email itself. The response is the
 * same whether the address was new or already subscribed, so it does not
 * confirm list membership to third parties.
 */
export async function POST(req: NextRequest) {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown";
  if (rateLimited(ip)) {
    return NextResponse.json(
      { error: "Too many subscribe attempts from this address. Try again later." },
      { status: 429 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const input = (body ?? {}) as Record<string, unknown>;

  // Honeypot: humans never fill it. Answer as if accepted so bots learn nothing.
  if (typeof input.website === "string" && input.website.length > 0) {
    return NextResponse.json({ ok: true, status: "subscribed" });
  }

  const email = normalizeNewsletterEmail(input.email);
  if (!email) {
    return NextResponse.json(
      { error: "Enter a valid email address." },
      { status: 400 },
    );
  }
  const source = isNewsletterSource(input.source) ? input.source : "footer";

  try {
    await subscribeToNewsletter(email, source);
    return NextResponse.json({ ok: true, status: "subscribed" });
  } catch (err) {
    console.error("[newsletter] subscribe failed:", (err as Error)?.message);
    return NextResponse.json(
      { error: "Could not save your subscription. Try again, or email support@syncbay.app." },
      { status: 500 },
    );
  }
}
