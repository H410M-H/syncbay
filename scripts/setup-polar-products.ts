/**
 * Provisions/verifies the private Polar products Syncbay sells:
 * 3 one-time credit packs + 8 recurring plan products
 * (Hobby/Pro/Max/Team x monthly/annual). Idempotent by product name;
 * existing products are verified for price, currency and interval and the
 * script fails rather than printing an ID for a mismatched product.
 *
 * Usage:
 *   POLAR_ENV=sandbox POLAR_ACCESS_TOKEN=... npx tsx scripts/setup-polar-products.ts [--dry-run]
 * --dry-run prints what would be created/verified and writes nothing
 * (no token required). Output env lines go to stdout; paste them into
 * Vercel yourself — never commit product IDs or tokens.
 */
import { createPolar } from "@polar-sh/sdk/2026-10";
import { CREDIT_PACK_LIST } from "../src/lib/billing/polar-products";
import { POLAR_PLAN_PRODUCTS } from "../src/lib/billing/polar-plan-products";
import { parsePolarEnvironment } from "../src/lib/billing/polar-env";

interface DesiredProduct {
  name: string;
  description: string;
  envVar: string;
  priceCents: number;
  recurringInterval: "month" | "year" | null;
}

const DESIRED: DesiredProduct[] = [
  ...CREDIT_PACK_LIST.map((pack) => ({
    name: pack.name,
    description: pack.description,
    envVar: pack.envVar,
    priceCents: pack.priceCents,
    recurringInterval: null,
  })),
  ...POLAR_PLAN_PRODUCTS.map((product) => ({
    name: product.name,
    description: product.description,
    envVar: product.envVar,
    priceCents: product.priceCents,
    recurringInterval: product.recurringInterval,
  })),
];

interface ExistingProduct {
  id: string;
  name: string;
  recurring_interval?: string | null;
  prices?: {
    amount_type?: string;
    price_amount?: number;
    price_currency?: string;
    is_archived?: boolean;
  }[];
}

function verify(desired: DesiredProduct, existing: ExistingProduct): void {
  const interval = existing.recurring_interval ?? null;
  if (interval !== desired.recurringInterval) {
    throw new Error(
      `${desired.name}: recurring_interval is ${interval ?? "one-time"}, expected ` +
        `${desired.recurringInterval ?? "one-time"}. Create a replacement product; ` +
        `refusing to emit ${desired.envVar}.`
    );
  }
  const fixed = (existing.prices ?? []).filter(
    (price) => price.amount_type === "fixed" && !price.is_archived
  );
  const match = fixed.find(
    (price) => price.price_amount === desired.priceCents && price.price_currency === "usd"
  );
  if (!match) {
    throw new Error(
      `${desired.name}: no active fixed USD price of ${desired.priceCents} cents ` +
        `(found ${fixed.map((p) => `${p.price_amount} ${p.price_currency}`).join(", ") || "none"}). ` +
        `Fix the product price; refusing to emit ${desired.envVar}.`
    );
  }
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const environment = parsePolarEnvironment(process.env.POLAR_ENV);
  if (!environment) {
    throw new Error('POLAR_ENV must be set to exactly "sandbox" or "production".');
  }
  const accessToken = process.env.POLAR_ACCESS_TOKEN?.trim();
  if (!accessToken && !dryRun) {
    throw new Error("POLAR_ACCESS_TOKEN is required (or pass --dry-run).");
  }

  if (dryRun && !accessToken) {
    console.error(`[dry-run] Polar (${environment}) products that would be created/verified:`);
    for (const desired of DESIRED) {
      console.error(
        `  ${desired.name} — ${desired.priceCents} cents USD, ` +
          `${desired.recurringInterval ? `every ${desired.recurringInterval}` : "one-time"}, private -> ${desired.envVar}`
      );
    }
    return;
  }

  const polar = createPolar({ accessToken: accessToken!, environment });
  const existingByName = new Map<string, ExistingProduct>();
  for await (const product of polar.products.iterList({ is_archived: false, limit: 100 })) {
    existingByName.set(product.name, product as ExistingProduct);
  }

  console.log(`\n# Polar (${environment}) private product IDs${dryRun ? " (dry-run)" : ""}\n`);
  for (const desired of DESIRED) {
    const existing = existingByName.get(desired.name);
    if (existing) {
      verify(desired, existing);
      console.error(`[exists]  ${desired.name} -> ${existing.id} (price/interval verified)`);
      console.log(`${desired.envVar}="${existing.id}"`);
      continue;
    }
    if (dryRun) {
      console.error(
        `[dry-run] would create ${desired.name} (${desired.priceCents} cents, ` +
          `${desired.recurringInterval ?? "one-time"}, private)`
      );
      continue;
    }
    const created = await polar.products.create({
      name: desired.name,
      description: desired.description,
      visibility: "private",
      recurring_interval: desired.recurringInterval,
      prices: [
        { amount_type: "fixed", price_amount: desired.priceCents, price_currency: "usd" },
      ],
    });
    verify(desired, created as ExistingProduct);
    console.error(`[created] ${desired.name} -> ${created.id} (visibility: private)`);
    console.log(`${desired.envVar}="${created.id}"`);
  }
}

main().catch((err) => {
  console.error("Failed to provision Polar products:", err instanceof Error ? err.message : err);
  process.exit(1);
});
