// The billing page and the paywall (/design/billing, fake data): behaviour and layout that an accessibility scan does not cover.
import { expect, test } from "@playwright/test";

const PREVIEW = "/design/billing";
const STATES = ["free", "confirming", "still-confirming", "fix-pack", "guardian", "canceling", "past-due", "member", "loading"];

for (const state of STATES) {
  test(`${PREVIEW}?state=${state} does not scroll sideways at 375 px`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`${PREVIEW}?state=${state}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}

test("free: what is locked, the next free audit, and both ways to buy", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=free`);
  await expect(page.getByRole("heading", { name: /Free scan/ })).toBeVisible();
  // Two things are locked on a free app: fix pull requests and audits on every push.
  await expect(page.getByText("Locked: ")).toHaveCount(2);
  await expect(page.getByText(/Next free audit/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Buy Fix Pack/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Start Guardian/ }).first()).toBeVisible();
});

test("the Guardian card switches between monthly and yearly, and the button says the price", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=free`);
  const options = page.locator("#guardian");
  await expect(options.getByRole("button", { name: /Start Guardian, \$39/ })).toBeVisible();
  await options.getByRole("radio", { name: /\/yr/ }).click();
  await expect(options.getByRole("button", { name: /Start Guardian, \$390/ })).toBeVisible();
});

test("guardian: manage billing, nothing left to buy", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=guardian`);
  await expect(page.getByRole("heading", { name: /Guardian · Active/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage billing" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Unlock more for this app" })).toHaveCount(0);
});

test("manage billing says so plainly when the portal is not set up", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=guardian`);
  await page.getByRole("button", { name: "Manage billing" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Billing management isn't switched on yet" })).toBeVisible();
});

test("past due: an amber warning that names the way out", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=past-due`);
  await expect(page.getByRole("alert").filter({ hasText: "Update your card to keep Guardian." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage billing" })).toBeVisible();
});

test("canceling: says when it ends and how to resume", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=canceling`);
  await expect(page.getByText(/You can resume in Manage billing/)).toBeVisible();
});

test("a member sees the plan but no buy, manage or request buttons", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=member`);
  await expect(page.getByText("Ask an admin to upgrade.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Buy Fix Pack|Start Guardian|Manage billing|Send request|Pay \$/ })).toHaveCount(0);
});

test("confirming: a status that is announced; after 30 s the honest 'still confirming' with a Check again button", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=confirming`);
  await expect(page.getByRole("status").filter({ hasText: "Confirming your payment…" })).toBeVisible();
  await page.goto(`${PREVIEW}?state=still-confirming`);
  await expect(page.getByRole("status").filter({ hasText: "We haven't seen your payment yet" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible();
});

test("confirming ends by itself once the server says the payment is on", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=confirming-paid`);
  await expect(page.getByText("Confirming your payment…")).toHaveCount(0, { timeout: 10_000 });
});

test("expert: a quote shows its amount and a Pay button; an empty note is refused before sending", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=free`);
  await expect(page.getByText("Quote: $499")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay $499" })).toBeVisible();
  await page.getByLabel("What do you need help with?").fill("short");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "at least 10 characters" })).toBeVisible();
});

test("buying shows a plain problem and says nothing was charged", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=free`);
  await page.getByRole("button", { name: /Buy Fix Pack/ }).first().click();
  await expect(page.getByRole("alert").filter({ hasText: "You have not been charged" })).toBeVisible();
});

// ───────────── the paywall ─────────────

const demo = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "Paywall demo" });

test("Fix it on an app without a plan opens the paywall (no red error); Esc closes it and focus goes back to the button", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=free`);
  const fix = demo(page).getByRole("button", { name: /^Fix it/ });
  await fix.click();

  const dialog = page.getByRole("dialog", { name: "Fixes need a plan" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Fix Pack" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Guardian" })).toBeVisible();
  await expect(demo(page).getByRole("alert").filter({ hasText: "Fixes need a" })).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(fix).toBeFocused();
});

test("Tab stays inside the open paywall", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=free&paywall=open`);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  for (let press = 0; press < 14; press += 1) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest("[role='dialog']") !== null)).toBe(true);
  }
});

test("the 'Not now' button closes the paywall and returns focus to the button that opened it", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=free`);
  const open = demo(page).getByRole("button", { name: "Show the paywall" });
  await open.click();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();
});

// Records every transform the sheet is given while it opens.
const watchTransforms = (page: import("@playwright/test").Page) =>
  page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    new MutationObserver(() => {
      const el = document.querySelector("[role='dialog']");
      if (el instanceof HTMLElement && el.style.transform) seen.push(el.style.transform);
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });
  });
const seenTransforms = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);

test("with 'reduce motion' the paywall only fades: it never slides", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await watchTransforms(page);
  await page.goto(`${PREVIEW}?state=free`);
  await demo(page).getByRole("button", { name: "Show the paywall" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForTimeout(500);
  expect((await seenTransforms(page)).filter((value) => /translate/.test(value) && !/translateY\(0(px)?\)|none/.test(value))).toEqual([]);
});

test("without it the paywall slides up a little", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await watchTransforms(page);
  await page.goto(`${PREVIEW}?state=free`);
  await demo(page).getByRole("button", { name: "Show the paywall" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForTimeout(500);
  expect((await seenTransforms(page)).some((value) => /translateY\(\d/.test(value) && !/translateY\(0(px)?\)/.test(value))).toBe(true);
});

test("the open paywall does not scroll sideways at 375 px", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`${PREVIEW}?state=free&paywall=open`);
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
