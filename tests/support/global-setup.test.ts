// @vitest-environment node
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// T031 review — the clean-database check must really run before both suites: the Vitest global
// setup (skipping only when no local stack is running) and the Playwright global setup.

const localSupabase = vi.fn();
const assertCleanTestDatabase = vi.fn();

vi.mock("./local-supabase", () => ({
  localSupabase: () => localSupabase(),
  testAdminClient: vi.fn(),
}));
vi.mock("./clean-database", () => ({
  assertCleanTestDatabase: () => assertCleanTestDatabase(),
}));

const { setup } = await import("./global-setup");
const { default: e2eGlobalSetup } =
  await import("../../e2e/support/global-setup");

beforeEach(() => {
  localSupabase.mockReset();
  assertCleanTestDatabase.mockReset().mockResolvedValue(undefined);
});

describe("Vitest global setup", () => {
  it("checks the database before any test when the local stack is running", async () => {
    localSupabase.mockReturnValue({ url: "http://127.0.0.1:54321" });

    await setup();

    expect(assertCleanTestDatabase).toHaveBeenCalledTimes(1);
  });

  it("hands the local stack's settings to every test file once, as CI does", async () => {
    vi.stubEnv("SUPABASE_TEST_URL", undefined);
    vi.stubEnv("SUPABASE_TEST_PUBLISHABLE_KEY", undefined);
    vi.stubEnv("SUPABASE_TEST_SECRET_KEY", undefined);
    vi.stubEnv("SUPABASE_TEST_MAILPIT_URL", undefined);
    localSupabase.mockReturnValue({
      url: "http://127.0.0.1:54321",
      publishableKey: "sb_publishable_x",
      secretKey: "sb_secret_x",
      mailpitUrl: "http://127.0.0.1:54324",
    });

    try {
      await setup();

      expect(process.env.SUPABASE_TEST_URL).toBe("http://127.0.0.1:54321");
      expect(process.env.SUPABASE_TEST_PUBLISHABLE_KEY).toBe(
        "sb_publishable_x",
      );
      expect(process.env.SUPABASE_TEST_SECRET_KEY).toBe("sb_secret_x");
      expect(process.env.SUPABASE_TEST_MAILPIT_URL).toBe(
        "http://127.0.0.1:54324",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("stops the run when the database holds more than test data", async () => {
    localSupabase.mockReturnValue({ url: "http://127.0.0.1:54321" });
    assertCleanTestDatabase.mockRejectedValue(new Error("not test data"));

    await expect(setup()).rejects.toThrow("not test data");
  });

  it("skips the check only when no local stack is running (unit tests alone)", async () => {
    localSupabase.mockImplementation(() => {
      throw new Error(
        "Local Supabase is not running: start it with `npx supabase start` (integration tests need it).",
      );
    });

    await expect(setup()).resolves.toBeUndefined();
    expect(assertCleanTestDatabase).not.toHaveBeenCalled();
  });

  it("does not swallow any other problem, such as a non-local address", async () => {
    localSupabase.mockImplementation(() => {
      throw new Error("Integration tests run only on this machine.");
    });

    await expect(setup()).rejects.toThrow("only on this machine");
    expect(assertCleanTestDatabase).not.toHaveBeenCalled();
  });
});

describe("Playwright global setup", () => {
  it("checks the database before the end-to-end run", async () => {
    await e2eGlobalSetup();

    expect(assertCleanTestDatabase).toHaveBeenCalledTimes(1);
  });

  it("is wired into playwright.config.ts", () => {
    const config = readFileSync("playwright.config.ts", "utf8");

    expect(config).toMatch(
      /^\s*globalSetup:\s*"\.\/e2e\/support\/global-setup\.ts",/m,
    );
  });
});
