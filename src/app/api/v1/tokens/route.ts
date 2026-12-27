import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { auth } from "@/lib/auth";
import crypto from "crypto";
import { isScopeAllowedForRole, isTokenScope, scopeCeilingForRole, tokenExpiryFromDays, MAX_TOKEN_TTL_DAYS } from "@/lib/api/token-scope";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized. Please sign in." }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 64) : "Default API Token";
    // Least privilege by default; FULL_ACCESS must be requested explicitly
    // and is only granted to OWNER/ADMIN (see scope ceiling below).
    const scope = body.scope === undefined ? "READ_ONLY" : body.scope;
    if (!isTokenScope(scope)) {
      return NextResponse.json({ error: "Invalid scope. Expected READ_ONLY, DEPLOY_ONLY or FULL_ACCESS." }, { status: 400 });
    }
    const expiresAt = tokenExpiryFromDays(body.expiresInDays);
    if (!expiresAt) {
      return NextResponse.json({ error: `expiresInDays must be an integer between 1 and ${MAX_TOKEN_TTL_DAYS}.` }, { status: 400 });
    }

    // Explicit workspace when given; otherwise the user's first workspace.
    // Either way the caller's role in that workspace caps the token scope.
    const member = typeof body.workspaceId === "string" && body.workspaceId
      ? await db.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId: body.workspaceId, userId: session.user.id } },
          include: { workspace: true },
        })
      : await db.workspaceMember.findFirst({
          where: { userId: session.user.id },
          include: { workspace: true },
          orderBy: { joinedAt: "asc" },
        });

    if (!member) {
      return NextResponse.json({ error: "No workspace found for user. Please create one." }, { status: 400 });
    }
    if (scopeCeilingForRole(member.role) === null) {
      return NextResponse.json({ error: "Viewers cannot create API tokens." }, { status: 403 });
    }
    if (!isScopeAllowedForRole(scope, member.role)) {
      return NextResponse.json(
        { error: `Scope ${scope} exceeds your ${member.role} role. Maximum allowed: ${scopeCeilingForRole(member.role)}.` },
        { status: 403 }
      );
    }

    // Generate a secure token
    const rawToken = "sb_live_" + crypto.randomBytes(24).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

    const apiToken = await db.apiToken.create({
      data: {
        userId: session.user.id,
        workspaceId: member.workspaceId,
        name: name,
        tokenHash: tokenHash,
        scope: scope,
        expiresAt,
      },
    });

    return NextResponse.json(
      {
        id: apiToken.id,
        name: apiToken.name,
        scope: apiToken.scope,
        token: rawToken, // Return the raw token ONLY once
        createdAt: apiToken.createdAt,
        expiresAt: apiToken.expiresAt,
      },
      { status: 201 }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized. Please sign in." }, { status: 401 });
    }

    const tokens = await db.apiToken.findMany({
      where: {
        userId: session.user.id,
        revokedAt: null,
      },
      select: {
        id: true,
        name: true,
        scope: true,
        lastUsedAt: true,
        expiresAt: true,
        createdAt: true,
        workspaceId: true,
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json({ tokens });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
