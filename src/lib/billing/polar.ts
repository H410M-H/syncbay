import { createPolar, type Polar } from "@polar-sh/sdk/2026-10";
import { parsePolarEnvironment, type PolarEnvironment } from "./polar-env";

const globalForPolar = globalThis as unknown as { polarClient?: Polar };

export class PolarNotConfiguredError extends Error {
  constructor(message = "Polar billing is not configured on this server.") {
    super(message);
    this.name = "PolarNotConfiguredError";
  }
}

/** Exactly "sandbox" | "production"; anything else fails closed. */
export function getPolarEnvironment(): PolarEnvironment {
  const environment = parsePolarEnvironment(process.env.POLAR_ENV);
  if (!environment) {
    throw new PolarNotConfiguredError(
      "POLAR_ENV must be set to exactly \"sandbox\" or \"production\"."
    );
  }
  return environment;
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
