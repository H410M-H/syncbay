import { NextRequest, NextResponse } from "next/server";
import { unsubscribeByToken } from "@/lib/newsletter";
import {
  createRateLimiter,
  isPlausibleUnsubscribeToken,
} from "@/lib/newsletter-core";

export const dynamic = "force-dynamic";

// 10 unsubscribe attempts per IP per hour (per instance).
const rateLimited = createRateLimiter(10, 60 * 60 * 1000);

function clientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

function page(title: string, message: string, status: number): NextResponse {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title} — Syncbay</title></head><body style="font-family:system-ui,sans-serif;background:#050510;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:1rem"><main style="max-width:28rem;text-align:center"><h1 style="font-size:1.5rem">${title}</h1><p style="color:#94a3b8;line-height:1.6">${message}</p><p><a href="https://www.syncbay.app" style="color:#22d3ee">Back to syncbay.app</a></p></main></body></html>`;
  return new NextResponse(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

async function handle(token: unknown): Promise<"ok" | "invalid" | "error"> {
  if (!isPlausibleUnsubscribeToken(token)) return "invalid";
  try {
    const result = await unsubscribeByToken(token);
    return result.status === "unsubscribed" ? "ok" : "invalid";
  } catch (err) {
    console.error("[newsletter] unsubscribe failed:", (err as Error)?.message);
    return "error";
  }
}

/** Link target for the unsubscribe URL embedded in update emails. */
export async function GET(req: NextRequest) {
  if (rateLimited(clientIp(req))) {
    return page("Too many attempts", "Please try again later, or email support@syncbay.app and we will remove you.", 429);
  }
  const result = await handle(req.nextUrl.searchParams.get("token"));
  if (result === "ok") {
    return page("You're unsubscribed", "You will not receive Syncbay product update emails at this address.", 200);
  }
  if (result === "error") {
    return page("Something went wrong", "We could not process that just now. Email support@syncbay.app and we will remove you.", 500);
  }
  return page("Link not recognised", "This unsubscribe link is invalid or has been replaced by a newer one. Email support@syncbay.app and we will remove you.", 400);
}

/** One-click unsubscribe (RFC 8058) for mail clients. */
export async function POST(req: NextRequest) {
  if (rateLimited(clientIp(req))) {
    return NextResponse.json({ error: "Too many attempts. Try again later." }, { status: 429 });
  }
  let token: unknown = req.nextUrl.searchParams.get("token");
  if (!token) {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      token = body?.token;
    } catch {
      // fall through with no token
    }
  }
  const result = await handle(token);
  if (result === "ok") return NextResponse.json({ ok: true, status: "unsubscribed" });
  if (result === "error") {
    return NextResponse.json({ error: "Could not process unsubscribe." }, { status: 500 });
  }
  return NextResponse.json({ error: "Invalid unsubscribe token." }, { status: 400 });
}
