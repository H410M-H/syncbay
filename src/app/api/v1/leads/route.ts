import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { leadRateLimited, leadSchema, submitLead } from "@/lib/leads/lead-intake";

export const dynamic = "force-dynamic";

/**
 * Stored lead endpoint: enterprise contact form + plan waitlist ("Notify me"
 * when a Polar plan product is not configured). Public for enterprise leads;
 * a workspaceId is only linked when the signed-in caller is a member of it.
 * Answers 202 with a reference id.
 */
export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
  if (leadRateLimited(ip)) {
    return NextResponse.json(
      { error: "Too many submissions from this address. Try again later or email support@syncbay.app." },
      { status: 429 }
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = leadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please check the form", issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  let verifiedWorkspaceId: string | null = null;
  if (parsed.data.workspaceId) {
    const session = await getServerSession(authOptions).catch(() => null);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    if (userId) {
      const member = await db.workspaceMember.findFirst({
        where: { workspaceId: parsed.data.workspaceId, userId },
        select: { id: true },
      });
      if (member) verifiedWorkspaceId = parsed.data.workspaceId;
    }
  }

  try {
    const result = await submitLead(parsed.data, ip === "unknown" ? null : ip, verifiedWorkspaceId);
    return NextResponse.json({ accepted: true, reference: result.id ?? null, duplicate: result.status === "duplicate" }, { status: 202 });
  } catch (err) {
    console.error("[leads] intake failed:", (err as Error)?.message);
    return NextResponse.json({ error: "Could not record your message. Email support@syncbay.app." }, { status: 500 });
  }
}
