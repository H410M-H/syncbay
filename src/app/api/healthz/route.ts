import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
// Process readiness only: DB outages must not restart every otherwise healthy ECS task.
export function GET() {
  return NextResponse.json({ ok: true, build: process.env.VERCEL_GIT_COMMIT_SHA || process.env.BUILD_SHA || null }, { headers: { "Cache-Control": "no-store" } });
}
