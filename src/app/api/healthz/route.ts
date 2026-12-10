import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
// Process readiness only: DB outages must not restart every otherwise healthy ECS task.
export function GET() {
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
