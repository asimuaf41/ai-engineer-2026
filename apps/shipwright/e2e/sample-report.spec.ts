// The public sample report: the same dashboard as the founder's, fed with the demo report. Static, so no sign-in and no database.
import { expect, test } from "@playwright/test";

const PAGE = "/sample-report";

test("the banner says it is a demo and sends people to pricing", async ({ page }) => {
  await page.goto(PAGE);
  const banner = page.getByRole("region", { name: "About this page" });
  await expect(banner).toContainText("Sample report for a demo app.");
  await expect(banner.getByRole("link", { name: /Run a free scan on yours/ })).toHaveAttribute("href", "/pricing");
});

test("the 5-second story is on the page: 57 to 80, and the profiles leak 1,240 rows to 0", async ({ page }) => {
  await page.goto(PAGE);
  await expect(page.getByText("57 → 80", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("since your first audit (3 weeks)")).toBeVisible();
  const fixed = page.getByRole("region", { name: "What Shipwright fixed" });
  await expect(fixed.getByRole("article")).toHaveCount(2);
  await expect(fixed).toContainText("A stranger could count 1,240 rows in profiles");
  await expect(fixed).toContainText("A stranger sees 0 rows in profiles");
});

test("a fix without live proof says 'Fixed in code' with the audit date, and has no made-up before and after", async ({ page }) => {
  await page.goto(PAGE);
  const row = page.getByRole("article", { name: /Missing index on orders.user_id/ });
  await expect(row).toContainText("Fixed in code. Confirmed by the audit on 5 Dec 2026.");
  await expect(row.getByText("Before")).toHaveCount(0);
  const link = row.getByRole("link", { name: /PR #9/ });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noopener/);
});

test("every problem's button is shown but cannot be used, and says why to keyboard and screen reader users", async ({ page }) => {
  await page.goto(PAGE);
  const cards = page.getByRole("region", { name: "Open problems" }).getByRole("article");
  await expect(cards).toHaveCount(3);
  for (const card of await cards.all()) {
    const button = card.getByRole("button");
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription("Sign in to fix");
  }
  // Focusable (a real disabled button would be skipped by Tab), and the reason shows on focus.
  const first = cards.first().getByRole("button");
  await first.focus();
  await expect(cards.first().getByRole("tooltip")).toBeVisible();
});

test("the note on a disabled button can be dismissed with Escape", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "phone", "A phone has no Escape key.");
  await page.goto(PAGE);
  const card = page.getByRole("region", { name: "Open problems" }).getByRole("article").first();
  await card.getByRole("button").focus();
  await expect(card.getByRole("tooltip")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByRole("tooltip")).toBeHidden();
});

test("a 'Why not 100?' link still jumps to its card when a chip has hidden it, even a second time", async ({ page }) => {
  await page.goto(PAGE);
  const link = page.getByRole("region", { name: "Why not 100?" }).getByRole("link", { name: /Stripe webhook/ });
  const speed = page.getByRole("button", { name: /^Speed/ });
  for (let round = 0; round < 2; round++) {
    await speed.click();
    await expect(page.getByRole("region", { name: "Open problems" }).getByRole("article")).toHaveCount(1);
    await link.click();
    // The filter is cleared and the card is back.
    await expect(page.getByRole("button", { name: /^All/ })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("region", { name: "Open problems" }).getByRole("article")).toHaveCount(3);
  }
});

test("nothing on the page leads into the private app or asks the server for anything", async ({ page }) => {
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") posts.push(request.url());
  });
  await page.goto(PAGE);
  await expect(page.locator('a[href^="/o/"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Run audit/ })).toHaveCount(0);
  expect(posts).toEqual([]);
});

test("the area chips work and the address stays the same (the page is static)", async ({ page }) => {
  await page.goto(PAGE);
  const speed = page.getByRole("button", { name: /^Speed/ });
  await speed.click();
  await expect(speed).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Open problems" }).getByRole("article")).toHaveCount(1);
  expect(new URL(page.url()).search).toBe("");
});

test("it is prerendered: the problems are in the HTML before any script runs", async ({ request }) => {
  const html = await (await request.get(PAGE)).text();
  expect(html).toContain("Stripe webhook signature is not checked");
  expect(html).toContain("Sample report for a demo app.");
});

test("on a 375 px phone nothing scrolls sideways", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(PAGE);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("with 'reduce motion' the fixed rows are on screen at once, not faded in", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(PAGE);
  // Not scrolled to: rows that fade in on scroll must already be fully shown, even far below the fold.
  const rows = page.getByRole("region", { name: "What Shipwright fixed" }).getByRole("listitem");
  await expect(rows.first()).toHaveCSS("opacity", "1");
  await expect(rows.first()).toHaveCSS("transform", "none");
  await expect(rows.last()).toHaveCSS("opacity", "1");
});

test("the page has its own title and a link preview image that really exists", async ({ page, request }) => {
  await page.goto(PAGE);
  await expect(page).toHaveTitle(/Sample report/);
  const og = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(og).toBeTruthy();
  // The address in the tag is absolute (the real site's address); ask this test server for the same path.
  const preview = await request.get(new URL(og ?? "", "http://localhost").pathname);
  expect(preview.status()).toBe(200);
  expect(preview.headers()["content-type"]).toContain("image/png");
});
