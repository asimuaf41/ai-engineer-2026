// The Audit page preview (/design/audit, fake data): layout and behaviour that an accessibility scan does not cover.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const STATES = ["finished", "running", "queued", "canceled", "agent-failed", "many", "dismissed", "scan-failed", "stopped", "empty", "no-index"];

for (const state of STATES) {
  test(`/design/audit?state=${state} does not scroll sideways at 360 px`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/design/audit?state=${state}`);
    await page.waitForLoadState("networkidle");
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: document.documentElement.clientWidth }));
    expect(widths.page).toBeLessThanOrEqual(widths.window);
  });
}

test("a finished audit shows the score, the counts and the findings from worst to least bad", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=finished");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("acme-labs/notes-app");
  await expect(page.getByText("Audit of commit")).toBeVisible();
  await expect(page.getByRole("region", { name: "Production score" })).toContainText("54");
  const groups = await page.getByRole("heading", { level: 3 }).filter({ hasText: /^(Critical|High|Medium|Low) \(/ }).allTextContents();
  expect(groups).toEqual(["Critical (3)", "High (2)", "Medium (1)", "Low (1)"]);
});

test("a low-confidence AI finding says it needs a live check; the quote stays plain text", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=low-confidence");
  await expect(page.getByText("Needs a live check")).toBeVisible();
  await expect(page.getByText("AI · low confidence")).toBeVisible();
  // The fake quote contains a script tag as TEXT: it must be shown as text and never run.
  await expect(page.getByText("<script>alert('this stays plain text')</script>")).toBeVisible();
  // Only 6 lines of the 8-line quote are shown.
  await expect(page.getByText("// line 7")).toHaveCount(0);
});

test("the how-to-fix text is hidden until you open it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=dismissed");
  const hint = page.getByText("Create an index on notes (user_id).");
  await expect(hint).toBeHidden();
});

test("dismissed findings sit in a closed section with their count", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=dismissed");
  const summary = page.getByText("Dismissed (2)");
  await expect(summary).toBeVisible();
  await expect(page.getByRole("button", { name: /^Reopen finding/ }).first()).toBeHidden();
  await summary.click();
  await expect(page.getByRole("button", { name: /^Reopen finding/ }).first()).toBeVisible();
});

test("the Run audit button: members never see it, 'no index' disables it, a running audit says so", async ({ page }) => {
  await page.goto("/design/audit?state=member");
  await expect(page.getByRole("button", { name: /Run audit/ })).toHaveCount(0);
  await page.goto("/design/audit?state=no-index");
  await expect(page.getByRole("button", { name: "Run audit" })).toBeDisabled();
  await expect(page.getByText("Index your code first.")).toBeVisible();
  await page.goto("/design/audit?state=running");
  await expect(page.getByRole("button", { name: "Running…" })).toBeDisabled();
  await expect(page.getByRole("region", { name: "Checking your code" })).toBeVisible();
});

test("the live card shows the steps in order, the 5 AI reviews as one group, and the hard states in words", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=running");
  const card = page.getByRole("region", { name: "Checking your code" });
  await expect(card.getByText("AI review (in parallel)")).toBeVisible();
  await expect(card.getByText("Trying again", { exact: true }).first()).toBeVisible();
  await expect(card.getByText("You can close this tab. We’ll keep going.")).toBeVisible();
  // The live card already lists every review, so the separate "The checks" cards wait for the result.
  await expect(page.getByRole("heading", { name: "The checks" })).toHaveCount(0);
  await expect(card.getByRole("progressbar", { name: "Audit progress" })).toHaveAttribute("aria-valuenow", "33");
  // No old 3-second page refresh: nothing asks the server for the page again by itself.
  const requests: string[] = [];
  // Next prefetches the preview's nav links by itself: those are not a refresh of this page.
  page.on("request", (request) => {
    if (!request.headers()["next-router-prefetch"]) requests.push(request.url());
  });
  await page.waitForTimeout(4000);
  expect(requests.filter((url) => url.includes("/design/audit"))).toEqual([]);
});

test("a queued audit says it is waiting, and what it waits for", async ({ page }) => {
  await page.goto("/design/audit?state=queued");
  await expect(page.getByText("Waiting to start. If another audit of your workspace is running, this one starts right after it.")).toBeVisible();
});

test("Stop asks first, says what is kept, and a stopped audit says who stopped it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=running");
  await page.getByRole("button", { name: "Stop audit" }).click();
  const dialog = page.getByRole("dialog", { name: "Stop this audit?" });
  await expect(dialog).toContainText("Findings so far are kept.");
  await dialog.getByRole("button", { name: "Keep going" }).click();
  await expect(dialog).toBeHidden();
  await page.goto("/design/audit?state=canceled");
  await expect(page.getByText("Stopped by a team member")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run again" }).first()).toBeVisible();
});

test("a failed audit shows the stored message and a way to run again", async ({ page }) => {
  await page.goto("/design/audit?state=scan-failed");
  await expect(page.getByText("We couldn't read your code index. Please run the audit again.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run again" }).first()).toBeVisible();
});

test("a cut-off audit is called stopped and the button waits", async ({ page }) => {
  await page.goto("/design/audit?state=stopped");
  await expect(page.getByText("This audit stopped unexpectedly")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run audit" })).toBeDisabled();
});

test("Ask an expert: the form opens, has no accessibility violations, checks the length, sends, and says when to expect a reply", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=finished");
  await page.getByRole("button", { name: /^Ask an expert about/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Ask an expert" });
  await expect(dialog).toBeVisible();
  // Fades that are still running would make axe measure half-transparent colors (the other a11y spec waits the same way).
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.effect?.getComputedTiming().iterations === Infinity || animation.playState !== "running"));

  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);

  // Too short: the form says so and nothing is sent.
  await dialog.getByRole("button", { name: "Send" }).click();
  await expect(dialog.getByRole("alert")).toContainText("at least 10 characters");

  await dialog.getByLabel("What do you need help with?").fill("Can you help me fix this one please?");
  await dialog.getByRole("button", { name: "Send" }).click();
  await expect(dialog.getByRole("status")).toContainText("Sent. Asim will reply within 24 hours.");
  await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(dialog).toBeHidden();
});

test("Ask an expert works on a phone-sized screen without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=finished");
  await page.getByRole("button", { name: /^Ask an expert about/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Ask an expert" });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 9999)).toBeLessThanOrEqual(360);
});

test("each of the 4 proof badges, the live-only label, how we proved it, and Re-check", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/design/audit?state=finished");
  for (const badge of ["Proven live", "Not reproduced", "Couldn't check", "Code evidence only"]) await expect(page.getByText(badge, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Found in your live database", { exact: true })).toBeVisible();
  await expect(page.getByText("Live checks: ran · 2 proven")).toBeVisible();

  const line = page.getByText("A stranger with your public key can count 4 rows of notes.");
  await expect(line).toBeHidden();
  // The same card's "How we proved it" (every checked card has one).
  await page.locator("details").filter({ hasText: "4 rows of notes" }).getByText("How we proved it").click();
  await expect(line).toBeVisible();

  await page.getByRole("button", { name: "Re-check finding: Anyone can read every note" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Try again in a minute" })).toBeVisible();
});

test("members see the badges but no Re-check; with live checks off the header says so and links to the settings", async ({ page }) => {
  await page.goto("/design/audit?state=member");
  await expect(page.getByText("Proven live", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Re-check/ })).toHaveCount(0);

  await page.goto("/design/audit?state=live-off");
  await expect(page.getByText("Live checks: off")).toBeVisible();
  await expect(page.getByRole("link", { name: "Set them up" })).toHaveAttribute("href", /\/settings$/);
  await expect(page.getByRole("button", { name: /^Re-check/ })).toHaveCount(0);
});
