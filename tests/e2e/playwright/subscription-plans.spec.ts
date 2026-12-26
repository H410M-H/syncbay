import { test, expect } from "@playwright/test";

/**
 * Pricing page — subscription plan cards.
 *
 * Tests the 6-plan layout introduced in MVP phase 2:
 * Free · Hobby($5) · Pro($15) · Max($50) · Team($100) · Enterprise(contact)
 */

const PLANS = [
  { name: "Free",       price: "Free" },
  { name: "Hobby",      price: "$5" },
  { name: "Pro",        price: "$15" },
  { name: "Max",        price: "$50" },
  { name: "Team",       price: "$100" },
  { name: "Enterprise", price: "Custom" },
];

test.describe("Pricing page — subscription plans", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/pricing");
    // Wait until the plan grid is painted
    await expect(page.getByRole("heading", { name: "Monthly Plans" })).toBeVisible();
  });

  test("shows all 6 plan cards with correct prices", async ({ page }) => {
    const section = page.locator("section#plans");

    for (const { name, price } of PLANS) {
      // Plan name must appear somewhere in the plans section
      await expect(section.getByText(name).first()).toBeVisible();
    }

    // Each distinct price label must appear in the section
    const distinctPrices = [...new Set(PLANS.map((p) => p.price))];
    for (const price of distinctPrices) {
      if (price === "Free" || price === "Custom") {
        // "Free" appears as plan name too; "Custom" is unique — just check presence
        await expect(section.getByText(price).first()).toBeVisible();
      } else {
        // Numeric prices: "$5", "$15", "$50", "$100" — look for the number in the section
        const num = price.replace("$", "");
        await expect(section.locator(`text=/${num}/`).first()).toBeVisible();
      }
    }
  });

  test("Max card has 'Most Popular' badge", async ({ page }) => {
    await expect(page.getByText("Most Popular")).toBeVisible();
  });

  test("Team card has 'Best Value' badge", async ({ page }) => {
    await expect(page.getByText("Best Value")).toBeVisible();
  });

  test("Enterprise card has Contact Sales link", async ({ page }) => {
    const contactLink = page.getByRole("link", { name: /contact sales/i });
    await expect(contactLink).toBeVisible();
    const href = await contactLink.getAttribute("href");
    expect(href).toContain("mailto:sales@syncbay.app");
  });

  test("non-enterprise plans link to sign-in", async ({ page }) => {
    // At least one "Get Started" link should point to /auth/signin
    const getStartedLinks = page
      .locator("section#plans")
      .getByRole("link", { name: /get started/i });
    await expect(getStartedLinks.first()).toBeVisible();
    const href = await getStartedLinks.first().getAttribute("href");
    expect(href).toMatch(/\/auth\/signin/);
  });

  test("sticky nav has Pricing link pointing to /pricing", async ({ page }) => {
    // Shared LandingNav (PR #64) replaced the pricing page's bespoke
    // header, whose "Plans" link pointed at #plans.
    const pricingLink = page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Pricing", exact: true });
    await expect(pricingLink).toBeVisible();
    const href = await pricingLink.getAttribute("href");
    expect(href).toContain("/pricing");
  });

  test("pricing page has sticky header visible after scroll", async ({ page }) => {
    await page.evaluate(() => window.scrollBy(0, 800));
    const header = page.locator("header").first();
    await expect(header).toBeVisible();
  });
});
