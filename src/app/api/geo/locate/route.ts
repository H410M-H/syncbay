import { NextRequest, NextResponse } from "next/server";
import { routeClientRequest, getCoordinatesForCountry, getEdgeRegions, calculateDistanceKm } from "@/lib/edge/edge-router";
import { geoHeaders } from "@/lib/edge/geo-headers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const headers = req.headers;
  const geo = geoHeaders(headers);
  const country = geo.country || "US";
  const city = geo.city || "Edge Ingress";

  const clientIp =
    headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    headers.get("x-real-ip") ||
    "127.0.0.1";

  const latitude = geo.latitude;
  const longitude = geo.longitude;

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

  // Contains the client IP: never shared-cache this response.
  return NextResponse.json(
    {
      status: "ok",
      client: {
        ip: clientIp,
        country,
        city,
        coordinates: coords,
      },
      routing: decision,
      regions: allRegions,
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
