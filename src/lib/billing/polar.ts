import { createPolar, type Polar } from "@polar-sh/sdk/2026-10";

const globalForPolar = globalThis as unknown as { polarClient?: Polar };

export class PolarNotConfiguredError extends Error {
  constructor(message = "Polar billing is not configured on this server.") {
    super(message);
    this.name = "PolarNotConfiguredError";
  }
}

export function getPolarEnvironment(): "sandbox" | "production" {
  return process.env.POLAR_ENV === "sandbox" ? "sandbox" : "production";
}

function createPolarClient(): Polar {
  const accessToken = process.env.POLAR_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    throw new PolarNotConfiguredError("POLAR_ACCESS_TOKEN is not configured.");
  }

  return createPolar({
    accessToken,
    environment: getPolarEnvironment(),
  });
}

export function getPolarClient(): Polar {
  if (!globalForPolar.polarClient) {
    globalForPolar.polarClient = createPolarClient();
  }
  return globalForPolar.polarClient;
}
