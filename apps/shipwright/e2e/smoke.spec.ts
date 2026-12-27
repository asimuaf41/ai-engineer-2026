// Smoke tests (Day 17). No sign-in and no API key: only what any visitor can see. Elements are found by role and label, never by CSS.
import { expect, test } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { findKeys, scanBundle } from "../src/lib/live/bundle-scan";
import { PLANS } from "../src/lib/pricing";

test("home: has one h1 and no console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await page.waitForLoadState("networkidle");

  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("/pricing: shows the 4 plans from lib/pricing.ts", async ({ page }) => {
  await page.goto("/pricing");
  expect(PLANS).toHaveLength(4);

  const comparison = page.getByRole("table", { name: "What each Shipwright plan includes" });
  await expect(comparison.getByRole("columnheader")).toHaveCount(PLANS.length + 1); // plus the "Feature" column
  for (const plan of PLANS) {
    await expect(comparison.getByRole("columnheader", { name: plan.name, exact: true })).toBeVisible();
    // Each plan card's button says which plan it is for.
    await expect(page.getByRole("link", { name: `${plan.cta.label} for ${plan.name}`, exact: true })).toBeVisible();
  }
});

test("/login: has an email field with a label", async ({ page }) => {
  await page.goto("/login");
  const email = page.getByLabel("Email");
  await expect(email, "no email field: were the public Supabase settings set at build time?").toBeVisible();
  await expect(email).toHaveAttribute("type", "email");
});

test("signed out, a workspace page ends on /login", async ({ page }) => {
  await page.goto("/o/anything");
  await expect(page).toHaveURL(/\/login(\?|$)/);
});

test("/robots.txt and /sitemap.xml return 200", async ({ request }) => {
  // The content too: an empty or wrong file would also answer 200.
  for (const [address, expected] of [
    ["/robots.txt", /Sitemap:/i],
    ["/sitemap.xml", /<urlset[\s\S]*\/pricing/],
  ] as const) {
    const response = await request.get(address);
    expect(response.status(), address).toBe(200);
    expect(await response.text(), address).toMatch(expected);
  }
});

// We eat our own cooking: the scanner we point at our customers' sites, pointed at ours.
const PUBLIC_PAGES = ["/", "/pricing", "/login", "/demo", "/sample-report", "/ask"];

test("our own bundle has no secret key", async ({ baseURL }) => {
  test.setTimeout(60_000); // a cold deployed site can take a while
  const url = new URL(baseURL as string);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";

  for (const page of PUBLIC_PAGES) {
    const result = await scanBundle(`${url.origin}${page}`, local ? { allowLocalOrigin: url.origin } : {});
    // "No keys" only means something if the scan really read that page's JavaScript, all of it.
    expect(result.files, `files scanned from ${page}`).toBeGreaterThan(1);
    expect(result.complete, `${page}: the scan was cut short or a script did not load`).toBe(true);
    expect(result.keys.map((key) => `${key.path} ${key.role} ${key.preview}`), page).toEqual([]);
  }
});

// A page only loads some of the code. Locally and in CI we have the build itself: every file a browser could ever download.
test("no file of the built JavaScript has a secret key", async () => {
  test.skip(!!process.env.SMOKE_BASE_URL, "A deployed site: we don't have its build folder here (its pages are scanned above).");
  const folder = path.join(test.info().config.rootDir, "..", ".next", "static");
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".js"));
  expect(files.length, "built JavaScript files").toBeGreaterThan(10);
  const found = files.flatMap((name) => findKeys(readFileSync(path.join(folder, name), "utf8"), name));
  expect(found.map((key) => `${key.path} ${key.role} ${key.preview}`)).toEqual([]);
});

// Signed out, the header is as it was: "Dashboard" is there, and there is no "My app" link.
test("signed out, the header has Dashboard and no My app link", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const menu = page.getByRole("button", { name: "Open menu" });
  if (await menu.isVisible()) await menu.click();
  await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toHaveAttribute("href", "/dashboard");
  await expect(page.getByRole("link", { name: "My app", exact: true })).toHaveCount(0);
});
