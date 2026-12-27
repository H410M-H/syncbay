import { test, expect } from "@playwright/test";

/**
 * Landing nav mobile menu — regression: the header's backdrop-filter made
 * it the containing block for the fixed menu overlay, trapping the panel
 * in the 64px header box and clipping every link. Menu is portaled now.
 */
test.describe("Landing nav — mobile menu", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("opens with visible links and a normally-sized CTA", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Toggle navigation menu" }).click();

    const menu = page.getByRole("navigation", { name: "Mobile" });
    await expect(menu).toBeVisible();
    for (const label of ["Compare", "Templates", "Docs", "Pricing", "FAQ"]) {
      await expect(menu.getByRole("link", { name: label })).toBeVisible();
    }

    const cta = page.getByRole("link", { name: /Start Deploying|Console Dashboard/ }).last();
    await expect(cta).toBeVisible();
    const box = await cta.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeLessThanOrEqual(56);
    expect(box!.width).toBeLessThanOrEqual(390);

    await page.getByRole("button", { name: "Close menu" }).click();
    await expect(menu).toBeHidden();
  });
});

test.describe("Landing nav — desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("shows primary links, no hamburger", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Toggle navigation menu" })).toBeHidden();
  });
});

// CI rerun: quality-gates action download timed out (infra).
