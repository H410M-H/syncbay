import { NextRequest, NextResponse } from "next/server";
import { routeClientRequest, getCoordinatesForCountry, getEdgeRegions, calculateDistanceKm } from "@/lib/edge/edge-router";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const headers = req.headers;
  const country =
    headers.get("cf-ipcountry") ||
    "US";

  const city =
    headers.get("cf-ipcity") ||
    "Edge Ingress";

  const clientIp =
    headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    headers.get("x-real-ip") ||
    "127.0.0.1";

  const latHeader = headers.get("cf-iplatitude");
  const lonHeader = headers.get("cf-iplongitude");
  const latitude = latHeader ? parseFloat(latHeader) : undefined;
  const longitude = lonHeader ? parseFloat(lonHeader) : undefined;

  const decision = routeClientRequest({
    country,
    city,
    clientIp,
    latitude,
    longitude,
  });

  const coords =
    latitude !== undefined && longitude !== undefined
      ? { lat: latitude, lon: longitude }
      : getCoordinatesForCountry(country);

  const allRegions = getEdgeRegions().map((reg) => {
    const dist = calculateDistanceKm(coords.lat, coords.lon, reg.latitude, reg.longitude);
    return {
      id: reg.id,
      name: reg.name,
      location: reg.location,
      status: reg.status,
      distanceKm: dist,
      latencyMs: Math.max(8, Math.round(reg.averageLatencyMs + (dist / 1000) * 4.8)),
    };
  });

  return NextResponse.json({
    status: "ok",
    client: {
      ip: clientIp,
      country,
      city,
      coordinates: coords,
    },
    routing: decision,
    regions: allRegions,
  });
}
