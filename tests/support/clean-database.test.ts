// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createTestUser, KEEPER_ADMIN_EMAIL, removeTestData } from "./auth";
import {
  assertCleanTestDatabase,
  cleanDatabaseProblem,
} from "./clean-database";

// T031 — the integration and e2e suites share the local database with whatever else is in it.
// Extra members (demo data, a crashed run's leftovers) silently changed the "last admin" results
// and cascaded into 12 failures (owner audit 2026-12-02). The setup now stops first, plainly.

// The local-database case reads `supabase status` and creates a member: like the other
// integration suites, it gets more than the 5 s default.
vi.setConfig({ testTimeout: 20_000 });

describe("cleanDatabaseProblem", () => {
  it("has nothing to say about an empty members table", () => {
    expect(cleanDatabaseProblem([])).toBeNull();
  });

  it("accepts the keeper admin a previous run left behind", () => {
    expect(cleanDatabaseProblem([KEEPER_ADMIN_EMAIL])).toBeNull();
  });

  it("refuses demo data, naming the domain and the fix — never a whole address", () => {
    const problem = cleanDatabaseProblem([
      KEEPER_ADMIN_EMAIL,
      "admin@demo.example.com",
      "sales@demo.example.com",
    ]);

    expect(problem).toContain("2 members");
    expect(problem).toContain("demo.example.com");
    expect(problem).toContain("npx supabase db reset");
    expect(problem).not.toContain("admin@");
    expect(problem).not.toContain("sales@");
    expect(problem).not.toContain("keeper");
  });

  it("never prints a stored value that has no domain (P10, security review)", () => {
    const problem = cleanDatabaseProblem(["someone"]);

    expect(problem).toContain("(no domain)");
    expect(problem).not.toContain("someone");
  });

  it("lists each domain once, in order, and says “member” for one", () => {
    expect(cleanDatabaseProblem(["a@zeta.example.com"])).toContain(
      "1 member that",
    );
    const problem = cleanDatabaseProblem([
      "x@zeta.example.com",
      "y@alpha.example.com",
      "z@zeta.example.com",
    ]);
    expect(problem).toContain("alpha.example.com, zeta.example.com");
  });
});

describe("assertCleanTestDatabase fails closed", () => {
  /** A client whose members read answers `result` (no database involved). */
  const answering = (result: { data: unknown; error: unknown }) =>
    ({
      from: () => ({ select: async () => result }),
    }) as unknown as SupabaseClient;

  it("stops the run when the members read fails — it never counts as clean", async () => {
    await expect(
      assertCleanTestDatabase(
        answering({ data: null, error: { code: "PGRST301" } }),
      ),
    ).rejects.toThrow("test setup failed: PGRST301");
  });

  it("stops the run when the read returns nothing at all", async () => {
    await expect(
      assertCleanTestDatabase(answering({ data: null, error: null })),
    ).rejects.toThrow("test setup failed: no members read");
  });
});

describe("assertCleanTestDatabase (local Supabase)", () => {
  const DOMAIN = "clean-db-check.example.com";

  afterAll(async () => {
    await removeTestData(DOMAIN);
  });

  it("passes on the database this run is using, then stops once a stranger is in it", async () => {
    await expect(assertCleanTestDatabase()).resolves.toBeUndefined();

    await createTestUser(DOMAIN, "sales");

    await expect(assertCleanTestDatabase()).rejects.toThrow(DOMAIN);
  });
});
