import { NextResponse } from "next/server";
import { buildOpenApiSpec } from "@/lib/api/openapi-spec";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(buildOpenApiSpec(), {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
