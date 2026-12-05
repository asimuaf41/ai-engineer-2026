// The settings page preview (/design/settings, fake data): the behaviour an accessibility scan does not cover.
import { expect, test } from "@playwright/test";

const WARNING = "That's your SECRET key. Don't paste it anywhere. Use the publishable key (Supabase → Project Settings → API Keys).";

test("pasting a secret key shows the warning, and the secret never gets into the field", async ({ page }) => {
  await page.goto("/design/settings?state=admin");
  await page.waitForLoadState("networkidle");
  const field = page.getByLabel("Supabase publishable key");
  await field.fill("sb_secret_your-key-here");
  await expect(page.getByRole("alert").filter({ hasText: "SECRET key" })).toHaveText(WARNING);
  await expect(field).toHaveValue("sb_publishable_your-key-here"); // the saved public key stays, the secret is not there
});

test("members see the settings read-only: no fields, no buttons", async ({ page }) => {
  await page.goto("/design/settings?state=member");
  await expect(page.getByRole("button", { name: /Save|Verify/ })).toHaveCount(0);
  await expect(page.getByLabel("Site address")).toHaveCount(0);
  await expect(page.getByText("Ask an owner or admin to change these.")).toBeVisible();
});

test("the verify steps show the exact file, and a failed check says why", async ({ page }) => {
  await page.goto("/design/settings?state=admin");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("https://notes.acme-labs.com/.well-known/shipwright-verify.txt")).toBeVisible();
  await expect(page.getByText("shipwright-verify=0123456789abcdef0123456789abcdef")).toBeVisible();
  await page.getByRole("button", { name: "Verify my site" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "couldn't find the file" })).toBeVisible();
  await page.getByLabel("Site address").fill("https://other.example.com");
  await expect(page.getByRole("button", { name: "Verify my site" })).toBeDisabled();
});

for (const state of ["admin", "member", "errors"]) {
  test(`/design/settings?state=${state} does not scroll sideways at 360 px`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/design/settings?state=${state}`);
    await page.waitForLoadState("networkidle");
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: document.documentElement.clientWidth }));
    expect(widths.page).toBeLessThanOrEqual(widths.window);
  });
}
