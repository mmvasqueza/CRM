// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

// Review L247 — the integration-test helpers write and delete with the secret key, so they must
// only ever reach a Supabase running on this machine, whatever SUPABASE_TEST_* says.

const KEYS = {
  SUPABASE_TEST_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_TEST_SECRET_KEY: "sb_secret_test",
};

async function load(url: string) {
  vi.resetModules();
  vi.stubEnv("SUPABASE_TEST_URL", url);
  for (const [name, value] of Object.entries(KEYS)) vi.stubEnv(name, value);
  return import("./local-supabase");
}

const ENV_NAMES = [
  "SUPABASE_TEST_URL",
  "SUPABASE_TEST_PUBLISHABLE_KEY",
  "SUPABASE_TEST_SECRET_KEY",
  "SUPABASE_TEST_MAILPIT_URL",
] as const;

/** Loads the module with exactly these SUPABASE_TEST_* values and a fake `supabase status`. */
async function loadWith(
  env: Partial<Record<(typeof ENV_NAMES)[number], string>>,
  status: string | Error,
) {
  vi.resetModules();
  for (const name of ENV_NAMES) vi.stubEnv(name, env[name]);
  const execSync = vi.fn(() => {
    if (status instanceof Error) throw status;
    return status;
  });
  vi.doMock("node:child_process", () => ({ execSync }));
  return { ...(await import("./local-supabase")), execSync };
}

const STATUS = [
  'API_URL="http://127.0.0.1:54321"',
  'PUBLISHABLE_KEY="sb_publishable_status"',
  'SECRET_KEY="sb_secret_status"',
].join("\n");

afterEach(() => {
  vi.doUnmock("node:child_process");
  vi.unstubAllEnvs();
  vi.resetModules();
});

// T031 review — the global setup skips its database check only when no stack is running, so
// "not running" must be what a stopped stack actually produces, and a partly preset environment
// must never look like a stopped stack.
describe("localSupabase when the stack is stopped or partly configured", () => {
  it("says the stack is not running when `supabase status` itself fails", async () => {
    const { localSupabase } = await loadWith(
      {},
      new Error("Command failed: npx -y supabase@3.4.0 status -o env"),
    );

    expect(() => localSupabase()).toThrow(/Local Supabase is not running/);
  });

  it("fills in what a partly preset environment lacks from `supabase status`", async () => {
    const { localSupabase, execSync } = await loadWith(
      {
        SUPABASE_TEST_URL: "http://127.0.0.1:54321",
        SUPABASE_TEST_SECRET_KEY: "sb_secret_env",
      },
      STATUS,
    );

    expect(localSupabase()).toMatchObject({
      url: "http://127.0.0.1:54321",
      publishableKey: "sb_publishable_status",
      secretKey: "sb_secret_env",
    });
    expect(execSync).toHaveBeenCalledTimes(1);
  });

  it("does not run `supabase status` when everything is preset (CI, or after the global setup)", async () => {
    const { localSupabase, execSync } = await loadWith(
      {
        SUPABASE_TEST_URL: "http://127.0.0.1:54321",
        SUPABASE_TEST_PUBLISHABLE_KEY: "sb_publishable_env",
        SUPABASE_TEST_SECRET_KEY: "sb_secret_env",
      },
      new Error("must not be called"),
    );

    expect(localSupabase().publishableKey).toBe("sb_publishable_env");
    expect(execSync).not.toHaveBeenCalled();
  });
});

describe("localSupabase", () => {
  it.each([
    "https://abcdefgh.supabase.co",
    "http://10.0.0.5:54321",
    "http://127.0.0.1.example.com:54321",
  ])("refuses %s: test data never goes to a real project", async (url) => {
    const { localSupabase } = await load(url);

    expect(() => localSupabase()).toThrow(/only on this machine/);
  });

  it.each(["http://127.0.0.1:54321", "http://localhost:54321"])(
    "accepts the local stack at %s",
    async (url) => {
      const { localSupabase } = await load(url);

      expect(localSupabase().url).toBe(url);
    },
  );
});
