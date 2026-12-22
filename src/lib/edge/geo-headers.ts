export interface GeoHeaders {
  country: string | undefined;
  city: string | undefined;
  latitude: number | undefined;
  longitude: number | undefined;
}

function coordinate(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function decodeCity(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function geoHeaders(headers: Headers): GeoHeaders {
  const prefix = process.env.VERCEL ? "x-vercel-ip-" : "cf-ip";
  return {
    country: headers.get(`${prefix}country`) || undefined,
    city: decodeCity(headers.get(`${prefix}city`)),
    latitude: coordinate(headers.get(`${prefix}latitude`)),
    longitude: coordinate(headers.get(`${prefix}longitude`)),
  };
}
