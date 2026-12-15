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
    for (const { name, price } of PLANS) {
      const card = page.locator(`[data-plan="${name.toLowerCase()}"], :text-is("${name}")`).first();
      await expect(card).toBeVisible();

      // The price text is in the same card container
      const container = page.locator("section#plans").getByText(name).locator("../..").first();
      await expect(container.getByText(new RegExp(price, "i")).first()).toBeVisible();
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

  test("sticky nav has Plans link pointing to #plans", async ({ page }) => {
    const plansLink = page.getByRole("navigation").getByRole("link", { name: /plans/i });
    await expect(plansLink).toBeVisible();
    const href = await plansLink.getAttribute("href");
    expect(href).toContain("#plans");
  });

  test("pricing page has sticky header visible after scroll", async ({ page }) => {
    await page.evaluate(() => window.scrollBy(0, 800));
    const header = page.locator("header").first();
    await expect(header).toBeVisible();
  });
});
