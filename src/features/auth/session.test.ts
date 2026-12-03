// @vitest-environment node
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestUser,
  removeTestData,
  signedInCookies,
} from "../../../tests/support/auth";
import { appEnvForLocalSupabase } from "../../../tests/support/local-supabase";

// T019 — every CRM page checks, on the server, who is asking (defence in depth behind the T017
// proxy; the proxy is a convenience, not the boundary). Against the real local Supabase: only an
// active member gets through, with their role; anyone else is sent to sign in.

vi.mock("server-only", () => ({}));

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      if (value === "") jar.delete(name);
      else jar.set(name, value);
    },
  }),
}));

const redirected = vi.hoisted(() => ({ to: "" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirected.to = to;
    throw new Error("NEXT_REDIRECT");
  },
}));

const DOMAIN = "t019-session.example.com";

async function signInAs(email: string): Promise<void> {
  jar.clear();
  for (const [name, value] of await signedInCookies(email))
    jar.set(name, value);
}

beforeEach(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  jar.clear();
  redirected.to = "";
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await removeTestData(DOMAIN);
});

describe("requireMember", () => {
  it.each(["admin", "sales"] as const)(
    "lets an active %s through, with their email and role",
    async (role) => {
      const user = await createTestUser(DOMAIN, role);
      await signInAs(user.email);
      const { requireMember } = await import("./session");

      const { member, supabase } = await requireMember();

      expect(member).toEqual({ userId: user.userId, email: user.email, role });
      // The client it returns acts as that person.
      const { data } = await supabase.auth.getUser();
      expect(data.user?.id).toBe(user.userId);
    },
  );

  it("sends a request without a session to /login", async () => {
    const { requireMember } = await import("./session");

    await expect(requireMember()).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected.to).toBe("/login");
  });

  it.each(["inactive", "none"] as const)(
    "refuses a signed-in person who is %s (deactivated, or not a member)",
    async (kind) => {
      const user = await createTestUser(DOMAIN, kind);
      await signInAs(user.email);
      const { requireMember } = await import("./session");

      await expect(requireMember()).rejects.toThrow("NEXT_REDIRECT");
      expect(redirected.to).toBe("/login?error=refused");
    },
  );

  it("throws (the page's error screen) rather than refusing when the lookup fails", async () => {
    const user = await createTestUser(DOMAIN, "sales");
    await signInAs(user.email);
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.includes("/rest/v1/members")
        ? Promise.resolve(
            Response.json({ code: "57P01", message: "down" }, { status: 500 }),
          )
        : realFetch(input, init);
    });
    const { requireMember } = await import("./session");

    await expect(requireMember()).rejects.toThrow(
      "member lookup failed (57P01)",
    );
    expect(redirected.to).toBe("");
  });
});
