// The fix review page preview (/design/fix, fake data): behaviour and layout that an accessibility scan does not cover.
import { expect, test } from "@playwright/test";

const PREVIEW = "/design/fix";
const STATES = ["review", "member", "unreadable", "human-check", "generating", "start-failed", "opening", "public", "approved", "needs-permission", "failed", "ai-gave-up", "template-gave-up", "stale", "discarded", "opened", "merged", "closed", "loading"];

for (const state of STATES) {
  test(`${PREVIEW}?state=${state} does not scroll sideways at 375 px`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`${PREVIEW}?state=${state}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}

test("approve is disabled until the box is ticked", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=review`);
  const approve = page.getByRole("button", { name: "Approve and open pull request" });
  await expect(approve).toBeDisabled();
  await page.getByRole("checkbox", { name: "I read the changes" }).click();
  await approve.click();
  await expect(page.getByRole("alert").filter({ hasText: "This is a preview" })).toBeVisible();
});

test("a member gets no buttons, only who has to approve", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=member`);
  await expect(page.getByText("Waiting for an admin to approve.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Approve|Discard/ })).toHaveCount(0);
});

test("code that looks like HTML is shown as text, one tab per file", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=human-check`);
  await expect(page.getByText("4 lines added and 1 removed in 2 files. Open every tab before you decide.")).toBeVisible();
  await page.getByRole("tab", { name: /banner\.ts/ }).click();
  await expect(page.getByText(`export const banner = "<script>alert('this stays text')</script>";`)).toBeVisible();
  await expect(page.getByText("new file", { exact: true })).toBeVisible();
  // The tag is text inside the code box, not an element there.
  await expect(page.getByRole("group", { name: "Changes in src/lib/banner.ts" }).locator("script")).toHaveCount(0);
  await expect(page.getByText("Checked by a human only")).toBeVisible();
  await expect(page.getByText("Look carefully at")).toBeVisible();
});

test("discard asks first, and a refusal is said in words", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=review`);
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Discard this fix?" });
  await dialog.getByRole("button", { name: "Discard fix" }).click();
  await expect(dialog.getByRole("alert")).toContainText("This is a preview");
});

test("a fix we cannot fully show cannot be approved, only discarded", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=unreadable`);
  await expect(page.getByText("We can’t show all of this fix")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve and open pull request" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Discard", exact: true })).toBeVisible();
});

test("a public repository is warned about before approval, a private one is not", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=public`);
  await expect(page.getByText("This repository is public")).toBeVisible();
  await page.goto(`${PREVIEW}?state=review`);
  await expect(page.getByText("This repository is public")).toHaveCount(0);
});

test("without permission there is a link to allow it, and trying again stays possible", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=needs-permission`);
  await page.getByRole("button", { name: "Open pull request" }).click();
  await expect(page.getByRole("link", { name: "Allow Shipwright to open pull requests" })).toHaveAttribute("href", "https://github.com/settings/installations/1");
  await expect(page.getByRole("button", { name: "Open pull request" })).toBeEnabled();
});

test("an open pull request can be viewed and refreshed, a merged one says what to do next", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=opened`);
  await expect(page.getByRole("link", { name: /View on GitHub/ })).toHaveAttribute("href", /\/pull\/7$/);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "GitHub is not asked here" })).toBeVisible();
  await page.goto(`${PREVIEW}?state=merged`);
  await expect(page.getByText("Merged ✓. Run the audit again to confirm it's fixed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh" })).toHaveCount(0);
});

// Day 19, part 4: making a fix and opening its pull request are workflows, and the page shows their steps.
test("a fix being made shows its steps, and there is no extra polling while the preview is frozen", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" || request.headers()["next-router-prefetch"]) return;
    if (/\/rest\/v1\//.test(request.url())) calls.push(request.url());
  });
  await page.goto(`${PREVIEW}?state=generating`);
  const card = page.getByRole("region", { name: "Making your fix" });
  await expect(card).toBeVisible();
  await expect(card.getByText("Reading your code")).toBeVisible();
  await expect(card.getByText("Writing the fix")).toBeVisible();
  await expect(card.getByText("Checking it")).toBeVisible();
  // Only the make-fix steps (none of the pull-request ones), and no Stop button for a fix.
  await expect(card.getByText("Opening the pull request")).toHaveCount(0);
  await expect(card.getByRole("button", { name: /Stop/ })).toHaveCount(0);
  await expect(card.getByRole("progressbar", { name: "Fix progress" })).toHaveAttribute("aria-valuenow", "33");
  await page.waitForTimeout(1500);
  expect(calls).toEqual([]);
});

test("an approved fix shows the pull-request steps, and a retry is said in words", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=opening`);
  const card = page.getByRole("region", { name: "Opening your pull request" });
  await expect(card.getByText("Checking your code didn't change")).toBeVisible();
  await expect(card.getByText("Trying again", { exact: true })).toBeVisible();
  await expect(card.getByText("Reading your code")).toHaveCount(0);
  // While the job runs there is no second "Open pull request" button to press.
  await expect(page.getByRole("button", { name: "Open pull request" })).toHaveCount(0);
});

test("if starting the job fails after approving, there is a Retry button and no second approve", async ({ page }) => {
  await page.goto(`${PREVIEW}?state=start-failed`);
  await page.getByRole("checkbox", { name: "I read the changes" }).click();
  await page.getByRole("button", { name: "Approve and open pull request" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Approved. Starting the PR failed." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve and open pull request" })).toHaveCount(0);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Approved. Starting the PR failed." })).toBeVisible();
});
