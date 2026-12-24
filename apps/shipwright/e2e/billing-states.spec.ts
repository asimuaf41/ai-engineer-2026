// The billing page's state table: one render test per state (Day 21 reality check). The real BillingScreen and billingView, fake data
// (/design/billing). The database side of "guardian ending" (cancel_at set) is proven in tests/billing/webhook-db.test.ts.
// One browser is enough for content; light, dark and phone are covered by the accessibility spec.
import { expect, type Page, test } from "@playwright/test";

test.skip(({ viewport, colorScheme }) => (viewport?.width ?? 0) < 1000 || colorScheme === "dark", "content is the same everywhere");

const open = (page: Page, state: string) => page.goto(`/design/billing?state=${state}`);
const plan = (page: Page, name: RegExp) => page.getByRole("heading", { name });
const expert = (page: Page) => page.locator("#expert");
const buy = (page: Page) => page.getByRole("button", { name: /Buy Fix Pack|Start Guardian/ });
const pay = (page: Page) => expert(page).getByRole("button", { name: /^Pay \$/ });

test("state free", async ({ page }) => {
  await open(page, "free");
  await expect(plan(page, /Free scan/)).toBeVisible();
  await expect(buy(page).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage billing" })).toHaveCount(0);
});

test("state fix pack", async ({ page }) => {
  await open(page, "fix-pack");
  await expect(plan(page, /Fix Pack/).first()).toBeVisible();
  await expect(page.getByText(/unlocked until/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Buy Fix Pack/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Start Guardian/ }).first()).toBeVisible();
});

test("state fix pack disputed: paused, no second Fix Pack, Guardian still offered", async ({ page }) => {
  await open(page, "disputed");
  await expect(plan(page, /Fix Pack · Paused/)).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "Your bank is reviewing this payment." })).toBeVisible();
  await expect(page.getByRole("button", { name: /Buy Fix Pack/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Start Guardian/ }).first()).toBeVisible();
});

test("state guardian active", async ({ page }) => {
  await open(page, "guardian");
  await expect(plan(page, /Guardian · Active/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /Renews/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage billing" })).toBeVisible();
  await expect(buy(page)).toHaveCount(0);
});

test("state guardian ending (cancel_at set)", async ({ page }) => {
  await open(page, "canceling");
  await expect(page.getByText(/You can resume in Manage billing/)).toBeVisible();
  await expect(page.getByText(/Ends/).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: /Renews/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage billing" })).toBeVisible();
});

test("state past due", async ({ page }) => {
  await open(page, "past-due");
  await expect(page.getByRole("alert").filter({ hasText: "Update your card to keep Guardian." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage billing" })).toBeVisible();
});

test("state expert requested", async ({ page }) => {
  await open(page, "expert-requested");
  await expect(expert(page).getByText("Waiting for a quote")).toBeVisible();
  await expect(pay(page)).toHaveCount(0);
});

test("state expert quoted: amount and Pay button", async ({ page }) => {
  await open(page, "expert-quoted");
  await expect(expert(page).getByText("Quote: $499")).toBeVisible();
  await expect(expert(page).getByRole("button", { name: "Pay $499" })).toBeVisible();
});

test("state expert paid: no Pay button", async ({ page }) => {
  await open(page, "expert-paid");
  await expect(expert(page).getByText("Paid, in progress")).toBeVisible();
  await expect(pay(page)).toHaveCount(0);
});
