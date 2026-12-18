// Behaviour of the app home page (the founder's report), checked on the design preview (fake data, no sign-in needed).
import { expect, test, type Page } from "@playwright/test";

const PREVIEW = "/design/report";
// The open-problem cards only. The fixed list below them has cards (articles) too, so a bare getByRole("article") would count both.
const problemCards = (page: Page) => page.getByRole("region", { name: "Open problems" }).getByRole("article");

test("the score, the change and the worst problem are on screen at once", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=problems`);
  await expect(page.getByRole("heading", { name: "Vibe Notes", level: 1 })).toBeVisible();
  await expect(page.getByRole("img", { name: /Production score 80 out of 100, needs work, up 6 since last audit/ })).toBeVisible();
  const why = page.getByRole("region", { name: "Why not 100?" });
  await expect(why.getByRole("listitem").first()).toContainText("Stripe webhook signature is not checked");
});

test("the 'why not 100' points add up to what is missing", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=problems`);
  const texts = await page.getByRole("region", { name: "Why not 100?" }).getByRole("listitem").allInnerTexts();
  const total = texts.reduce((sum, text) => sum + Number(/[−-](\d+)/.exec(text)?.[1] ?? 0), 0);
  expect(total).toBe(20);
});

test("filter chips are buttons that say if they are pressed, and the choice goes in the address", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=problems`);
  const all = page.getByRole("button", { name: /^All/ });
  const speed = page.getByRole("button", { name: /^Speed/ });
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await expect(problemCards(page)).toHaveCount(3);

  await speed.click();
  await expect(speed).toHaveAttribute("aria-pressed", "true");
  await expect(all).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(/area=performance/);
  await expect(problemCards(page)).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: "Showing 1 speed problems." })).toHaveCount(1);

  await all.click();
  await expect(page).not.toHaveURL(/area=/);
  await expect(problemCards(page)).toHaveCount(3);
});

test("a chip with no problems says so in friendly words and keeps the chips", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=problems&area=rls`);
  await expect(page.getByText("No database problems.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Database/ })).toHaveAttribute("aria-pressed", "true");
  await expect(problemCards(page)).toHaveCount(0);
});

test("chips work with the keyboard", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "phone", "A phone has no Tab key.");
  await page.goto(`${PREVIEW}?state=problems`);
  const security = page.getByRole("button", { name: /^Security/ });
  await security.focus();
  await page.keyboard.press("Enter");
  await expect(security).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/area=security/);
});

test("each card has exactly one call-to-action, and the card itself is not a button", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=problems`);
  const cards = problemCards(page);
  await expect(cards).toHaveCount(3);
  for (const card of await cards.all()) {
    await expect(card.getByRole("button").or(card.getByRole("link"))).toHaveCount(1);
  }
  await expect(cards.first().getByRole("button", { name: /Fix it/ })).toBeVisible(); // proven + owner
});

test("a member (not owner or admin) can read everything but is never offered 'Fix it'", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=member`);
  await expect(page.getByRole("button", { name: /Fix it/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Run audit/ })).toHaveCount(0);
});

test("never audited: no ring, no zero, one clear action", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=never-audited`);
  await expect(page.getByRole("heading", { name: "Let’s check your app" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Production score/ })).toHaveCount(0);
  await expect(page.getByText("out of 100", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Run first audit" })).toHaveCount(1);
});

test("a failed last audit shows the last good report with a plain reason", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=failed`);
  await expect(page.getByText("The last audit failed")).toBeVisible();
  await expect(page.getByText("The score below is from the audit before it.")).toBeVisible();
  await expect(page.getByRole("img", { name: /Production score 80/ })).toBeVisible();
});

test("while re-checking, the page stays and a chip shows the progress", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=re-running`);
  const chip = page.getByRole("button", { name: /Re-checking/ });
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute("aria-expanded", "false");
  await chip.click();
  await expect(chip).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("img", { name: /Production score 80/ })).toBeVisible();
});

test("with 30 problems the page does not scroll sideways, on a phone width too", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=problems-30`);
  await expect(problemCards(page)).toHaveCount(30);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);
});

test("if the code index can't be read, the report still shows and 'Run audit' is disabled with the reason", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=no-index`);
  await expect(page.getByRole("img", { name: /Production score 80/ })).toBeVisible();
  const run = page.getByRole("button", { name: "Run audit", exact: true });
  await expect(run).toBeDisabled();
  await expect(run).toHaveAccessibleDescription(/Index your code first/);
  await expect(page.getByRole("link", { name: "Go to the code index" })).toBeVisible();
});

test("the trend card says where the score started and how long it took", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=problems`);
  const trend = page.getByRole("region", { name: "Your trend" });
  await expect(trend).toContainText("57 → 80");
  await expect(trend).toContainText("since your first audit (3 weeks)");
  // The line is only a picture; the facts are also in a list for screen readers (one line per audit).
  await expect(trend.getByRole("listitem")).toHaveCount(6);
  await expect(trend.getByRole("listitem").first()).toHaveText("23 Nov 2026: 57 out of 100");
});

test("one audit: the trend says when it will show, and with nothing fixed the section is not there at all", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=first-audit`);
  await expect(page.getByRole("region", { name: "Your trend" })).toContainText("Your trend shows after the next audit.");
  await expect(page.getByRole("heading", { name: "What Shipwright fixed" })).toHaveCount(0);
});

test("fixed problems show the before and after when there is live proof, in words and not only colour", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=problems`);
  const row = page.getByRole("article", { name: /profiles/ });
  await expect(row.getByText("Before", { exact: true })).toBeVisible();
  await expect(row.getByText("After", { exact: true })).toBeVisible();
  await expect(row).toContainText("+25 points");
  await expect(row.getByRole("link", { name: /PR #12/ })).toHaveAttribute("rel", /noopener/);
});
