// Smoke tests (Day 17): a few fast checks that the app is alive and safe. Run locally, on every pull request, and against production.
//
//   pnpm build && pnpm smoke                                   (starts the built app on port 3000)
//   SMOKE_BASE_URL=https://your-site pnpm smoke                (checks a deployed site; use the address that does not redirect)
//
// The full browser suite has its own config: playwright.e2e.config.ts (pnpm test:e2e).
import { defineConfig, devices } from "@playwright/test";

const deployed = process.env.SMOKE_BASE_URL;
const baseURL = deployed || "http://localhost:3000";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "smoke.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { outputFolder: "reports/smoke", open: "never" }]],
  use: { baseURL, trace: "on-first-retry" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // Only for a local run: start the app that `pnpm build` produced. A deployed site needs no server.
  ...(deployed
    ? {}
    : {
        webServer: {
          command: "pnpm start",
          url: baseURL,
          // Never reuse what is already on port 3000 (a dev server, an old build): the run would pass or fail for the wrong code.
          reuseExistingServer: false,
          timeout: 60_000,
        },
      }),
});
