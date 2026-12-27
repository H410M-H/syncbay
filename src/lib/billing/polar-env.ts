/**
 * Polar environment selection, fail-closed: POLAR_ENV must be exactly
 * "sandbox" or "production". Anything else (unset, typo, different case)
 * means Polar billing is not configured — never silently production, which
 * could charge live cards with sandbox intent or vice versa.
 */
export type PolarEnvironment = "sandbox" | "production";

export function parsePolarEnvironment(value: string | undefined): PolarEnvironment | null {
  return value === "sandbox" || value === "production" ? value : null;
}

export function isPolarEnvironmentConfigured(): boolean {
  return parsePolarEnvironment(process.env.POLAR_ENV) !== null;
}
