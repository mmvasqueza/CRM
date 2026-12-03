import { defineConfig, devices } from "@playwright/test";
import { e2eAppEnv } from "./e2e/support/app";

/**
 * The app's test settings, or none when local Supabase is not running: the config must still
 * load (smoke tests, `--list`, editors). Database-backed specs then fail loudly on their own,
 * at their first call to the local stack (review L-T024).
 */
function appSettings(): Record<string, string> {
  try {
    return e2eAppEnv();
  } catch {
    return {};
  }
}

// End-to-end tests (constitution P8). CI runs `pnpm test:e2e` on Linux after `supabase start`;
// the app is served from a production build there and locally alike. Both get the
// test settings (local Supabase, captured mail, Turnstile test key) from e2e/support/app.ts.
const PORT = 3000;
// `localhost`, not 127.0.0.1: the Next dev server treats the IP as a cross-origin host.
const baseURL = `http://localhost:${PORT}`;
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  // The specs share one local database (members, the keeper admin): one at a time.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL, trace: "on-first-retry" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // Stops first if the local database holds anything but test fixtures (T031).
  globalSetup: "./e2e/support/global-setup.ts",
  globalTeardown: "./e2e/support/global-teardown.ts",
  webServer: {
    // A production build everywhere, as in CI: the dev server adds its own dev-tools button,
    // which takes keyboard focus and would make the accessibility run unstable (review L-T024).
    command: `pnpm build && pnpm start -p ${PORT}`,
    url: baseURL,
    // Always its own server with the test settings: a dev server already on :3000 may point
    // at another Supabase (review L-T024). Stop a running `pnpm dev` before `pnpm test:e2e`.
    reuseExistingServer: false,
    timeout: 180_000,
    env: appSettings(),
  },
});
