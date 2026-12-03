import { createPolar } from "@polar-sh/sdk/2026-10";
import { CREDIT_PACK_LIST } from "../src/lib/billing/polar-products";

async function main() {
  const accessToken = process.env.POLAR_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    throw new Error("POLAR_ACCESS_TOKEN is required to run this script.");
  }

  const environment =
    process.env.POLAR_ENV === "sandbox" ? "sandbox" : "production";

  const polar = createPolar({
    accessToken,
    environment,
  });

  const existingByName = new Map<string, string>();
  for await (const product of polar.products.iterList({
    is_archived: false,
    limit: 100,
  })) {
    existingByName.set(product.name, product.id);
  }

  console.log(`\n# Polar (${environment}) Private Credit Pack Product IDs\n`);

  for (const pack of CREDIT_PACK_LIST) {
    let productId = existingByName.get(pack.name);

    if (!productId) {
      const created = await polar.products.create({
        name: pack.name,
        description: pack.description,
        visibility: "private",
        recurring_interval: null,
        prices: [
          {
            amount_type: "fixed",
            price_amount: pack.priceCents,
            price_currency: "usd",
          },
        ],
      });
      productId = created.id;
      console.error(`[created] ${pack.name} -> ${productId} (visibility: private)`);
    } else {
      console.error(`[exists]  ${pack.name} -> ${productId}`);
    }

    console.log(`${pack.envVar}="${productId}"`);
  }
}

main().catch((err) => {
  console.error("Failed to provision Polar credit products:", err);
  process.exit(1);
});
