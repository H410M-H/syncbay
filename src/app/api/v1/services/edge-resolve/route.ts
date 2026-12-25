import { NextRequest, NextResponse } from "next/server";
import { resolveServiceRouteFromDb } from "@/lib/edge/resolve";
import { maybeFailStuckDeployments } from "@/lib/orchestrator/recovery";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const subdomain = searchParams.get("subdomain");
  if (!subdomain) return NextResponse.json({ error: "Missing subdomain" }, { status: 400 });

  // Fire-and-forget (throttled): a stuck deployment fails and its route is restored
  // even if nobody opens the dashboard and no cron is configured.
  void maybeFailStuckDeployments();
  const route = await resolveServiceRouteFromDb(subdomain);
  if (!route) return NextResponse.json({ status: "NOT_FOUND" }, { status: 404 });

  return NextResponse.json(route);
}
