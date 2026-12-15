import { test, expect } from "@playwright/test";
import path from "path";
import fs from "fs";

/**
 * Settings → API Keys management.
 *
 * Requires an authenticated session. Auth state is loaded from
 * tests/fixtures/auth-state.json when available; otherwise the test is skipped
 * with a clear message so CI doesn't red on a missing fixture.
 */

const AUTH_STATE = path.join(__dirname, "../../fixtures/auth-state.json");

function authFixture() {
  if (!fs.existsSync(AUTH_STATE)) return undefined;
  return AUTH_STATE;
}

test.describe("API Keys — settings page", () => {
  test.use({ storageState: authFixture() as string });

  test.beforeEach(async ({ page }) => {
    if (!fs.existsSync(AUTH_STATE)) {
      test.skip(true, "auth-state.json not found — run `npm run test:e2e:auth` to generate it");
    }
    await page.goto("/dashboard/settings");
    await expect(page.getByRole("heading", { name: /api.*token/i })).toBeVisible({ timeout: 10_000 });
  });

  test("API Tokens section is visible", async ({ page }) => {
    await expect(page.getByText(/api.*token|access token/i)).toBeVisible();
  });

  test("New Token button opens creation modal", async ({ page }) => {
    await page.getByRole("button", { name: /new token/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("heading", { name: /new.*token|create.*token/i })).toBeVisible();
  });

  test("can fill token name and select scope", async ({ page }) => {
    await page.getByRole("button", { name: /new token/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();

    const nameInput = page.getByRole("dialog").getByLabel(/name/i);
    await nameInput.fill("E2E Test Token");
    await expect(nameInput).toHaveValue("E2E Test Token");

    // Scope selector — click READ_ONLY option
    const readOnlyOption = page.getByRole("dialog").getByText(/read.?only/i).first();
    await readOnlyOption.click();
  });

  test("Plugin API Keys section is visible", async ({ page }) => {
    await expect(page.getByText(/plugin.*api.*key|integration.*key/i)).toBeVisible();
  });

  test("Access Keys section is visible", async ({ page }) => {
    await expect(page.getByText(/access key/i)).toBeVisible();
  });
});

test.describe("API Keys — unauthenticated redirect", () => {
  test("settings page redirects to sign-in when logged out", async ({ page }) => {
    await page.goto("/dashboard/settings");
    await expect(page).toHaveURL(/\/auth\/signin/);
  });
});
