import { NextResponse } from "next/server";
import { buildOpenApiSpec } from "@/lib/api/openapi-spec";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(buildOpenApiSpec(), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400",
      "CDN-Cache-Control": "public, s-maxage=86400, stale-while-revalidate=86400",
    },
  });
}
