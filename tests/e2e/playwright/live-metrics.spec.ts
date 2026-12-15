import { test, expect } from "@playwright/test";
import path from "path";
import fs from "fs";

/**
 * Live Metrics panel — service detail page.
 *
 * Validates that the Live Metrics section is rendered in the service detail
 * page. Requires auth; skipped when auth-state.json is not present.
 */

const AUTH_STATE = path.join(__dirname, "../../fixtures/auth-state.json");

test.describe("Live Metrics panel", () => {
  test.use({ storageState: fs.existsSync(AUTH_STATE) ? AUTH_STATE : undefined as unknown as string });

  test.beforeEach(async ({ page }) => {
    if (!fs.existsSync(AUTH_STATE)) {
      test.skip(true, "auth-state.json missing — skipping live-metrics tests");
    }
  });

  test("services list page loads", async ({ page }) => {
    await page.goto("/dashboard/services");
    await expect(page.getByRole("heading", { name: /service/i })).toBeVisible({ timeout: 10_000 });
  });

  test("service detail page shows Live Metrics section", async ({ page }) => {
    await page.goto("/dashboard/services");

    // If there's at least one service, navigate into it
    const serviceLinks = page.getByRole("link").filter({ hasText: /view|details|open/i });
    const count = await serviceLinks.count();

    if (count === 0) {
      // No services to click — verify the services page loaded without error instead
      await expect(page.getByRole("heading", { name: /service/i })).toBeVisible();
      return;
    }

    await serviceLinks.first().click();
    await expect(page).toHaveURL(/\/dashboard\/services\/.+/);

    // The Live Metrics section heading
    await expect(page.getByText(/live metrics/i)).toBeVisible({ timeout: 8_000 });

    // Metric labels — rendered regardless of whether data is available
    for (const label of ["CPU", "Memory", "Net In", "Net Out"]) {
      await expect(page.getByText(new RegExp(label, "i"))).toBeVisible();
    }
  });
});

test.describe("Deployment detail — log filters", () => {
  test.use({ storageState: fs.existsSync(AUTH_STATE) ? AUTH_STATE : undefined as unknown as string });

  test.beforeEach(async ({ page }) => {
    if (!fs.existsSync(AUTH_STATE)) {
      test.skip(true, "auth-state.json missing");
    }
  });

  test("deployment detail page shows log stream filter buttons", async ({ page }) => {
    await page.goto("/dashboard/deployments");
    const deploymentLinks = page.getByRole("link").filter({ hasText: /view|details|open/i });
    if (await deploymentLinks.count() === 0) {
      test.skip(true, "no deployments available to test");
    }

    await deploymentLinks.first().click();
    await expect(page).toHaveURL(/\/dashboard\/deployments\/.+/);

    // Log filter buttons: All, Build, Runtime, System
    for (const label of ["All", "Build", "Runtime", "System"]) {
      await expect(page.getByRole("button", { name: new RegExp(`^${label}$`, "i") })).toBeVisible({
        timeout: 8_000,
      });
    }
  });
});
