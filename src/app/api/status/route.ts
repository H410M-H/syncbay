import { NextResponse } from "next/server";
import { getPublicStatus } from "@/lib/public-status";

export const dynamic = "force-dynamic";

/**
 * Public platform status JSON. Always HTTP 200 — state is in the body, so a
 * transport failure is distinguishable from a platform outage. Payload is
 * allowlisted and cached server-side (30 s); see src/lib/public-status.ts.
 */
export async function GET() {
  const status = await getPublicStatus();
  return NextResponse.json(status, {
    headers: {
      "Cache-Control": "public, max-age=30, s-maxage=30, stale-while-revalidate=60",
      "CDN-Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
    },
  });
}
