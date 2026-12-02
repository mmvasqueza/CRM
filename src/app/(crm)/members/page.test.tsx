// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  beforeAll,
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
  type TestUser,
} from "../../../../tests/support/auth";
import { appEnvForLocalSupabase } from "../../../../tests/support/local-supabase";

// T022 — /members and the CRM navigation, wired to the real local Supabase: an admin sees and
// manages the team; a sales member is told only admins can, and gets no member data; the
// Members link is offered to admins only.

vi.mock("server-only", () => ({}));
vi.setConfig({ testTimeout: 20_000 });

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

const navigation = vi.hoisted(() => ({ redirectedTo: "", path: "/members" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    navigation.redirectedTo = to;
    throw new Error("NEXT_REDIRECT");
  },
  usePathname: () => navigation.path,
}));

const DOMAIN = "t022-page.example.com";
let admin: TestUser;
let sales: TestUser;

beforeAll(async () => {
  admin = await createTestUser(DOMAIN, "admin");
  sales = await createTestUser(DOMAIN, "sales");
}, 60_000);

beforeEach(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  jar.clear();
  navigation.redirectedTo = "";
  navigation.path = "/members";
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await removeTestData(DOMAIN);
});

async function signInAs(user: TestUser): Promise<void> {
  for (const [name, value] of await signedInCookies(user.email)) {
    jar.set(name, value);
  }
}

async function renderMembers(): Promise<string> {
  const { default: MembersPage } = await import("./page");
  return renderToStaticMarkup(await MembersPage());
}

describe("/members", () => {
  it("shows an admin the team, with each member's status", async () => {
    await signInAs(admin);

    const html = await renderMembers();

    expect(html).toContain("<h1");
    expect(html).toContain("Members");
    expect(html).toContain(sales.email);
    expect(html).toContain("Send invitation");
  });

  it("tells a sales member only admins can manage members, and shows no member data", async () => {
    await signInAs(sales);

    const html = await renderMembers();

    expect(html).toContain("Only an admin can manage members.");
    expect(html).not.toContain(admin.email);
    expect(html).not.toContain("Send invitation");
  });

  it("sends a request without a session to /login", async () => {
    await expect(renderMembers()).rejects.toThrow("NEXT_REDIRECT");
    expect(navigation.redirectedTo).toBe("/login");
  });
});

describe("the CRM navigation", () => {
  async function renderNav(isAdmin: boolean, path: string): Promise<string> {
    navigation.path = path;
    const { CrmNav } = await import("../CrmNav");
    return renderToStaticMarkup(<CrmNav isAdmin={isAdmin} />);
  }

  it("offers Members to admins, and marks the page in use", async () => {
    const html = await renderNav(true, "/members");

    expect(html).toMatch(
      /<a(?=[^>]*href="\/members")(?=[^>]*aria-current="page")[^>]*>Members<\/a>/,
    );
    expect(html).toMatch(/<a(?=[^>]*href="\/leads")[^>]*>Leads<\/a>/);
    expect(html).not.toMatch(/href="\/leads"[^>]*aria-current/);
  });

  it("marks Leads on a lead's own page, and offers no Members link to sales", async () => {
    const html = await renderNav(false, "/leads/123");

    expect(html).toMatch(
      /<a(?=[^>]*href="\/leads")(?=[^>]*aria-current="page")[^>]*>Leads<\/a>/,
    );
    expect(html).not.toContain("/members");
  });
});
