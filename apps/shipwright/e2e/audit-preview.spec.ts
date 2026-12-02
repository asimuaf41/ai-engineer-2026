// The Audit page preview (/design/audit, fake data): layout and behaviour that an accessibility scan does not cover.
import { expect, test } from "@playwright/test";

const STATES = ["finished", "running", "agent-failed", "many", "dismissed", "scan-failed", "stopped", "empty", "no-index"];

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
  expect(groups).toEqual(["Critical (2)", "High (2)", "Medium (1)", "Low (1)"]);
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
  await expect(page.getByRole("status").filter({ hasText: "We’re checking your code" })).toBeVisible();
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
