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

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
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
