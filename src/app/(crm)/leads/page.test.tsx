// @vitest-environment node
import { randomUUID } from "node:crypto";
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
import {
  appEnvForLocalSupabase,
  testAdminClient,
} from "../../../../tests/support/local-supabase";

// T019 — the /leads page and the CRM frame around it, wired to the real local Supabase: the
// signed-in member sees the leads (filtered by the address's query) and who they are signed in as.

vi.mock("server-only", () => ({}));

// Each test signs in for real and renders server components that load the whole page module on
// first use: well over Vitest's 5 s default on a cold start.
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

const redirected = vi.hoisted(() => ({ to: "" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirected.to = to;
    throw new Error("NEXT_REDIRECT");
  },
  // The CRM navigation (CrmNav) marks the section in use from the address.
  usePathname: () => "/leads",
}));

const DOMAIN = "t019-page.example.com";
const MARKER = `pg${randomUUID().slice(0, 8)}`;
let sales: TestUser;

async function insertLead(name: string, status: string): Promise<void> {
  const at = new Date().toISOString();
  const { error } = await testAdminClient()
    .from("leads")
    .insert({
      email_normalized: `${randomUUID().slice(0, 8)}@${DOMAIN}`,
      name,
      company: `${MARKER} Ltd`,
      language: "es",
      status,
      consent_at: at,
      consent_version: "v1",
    });
  if (error) throw new Error(`test setup failed: ${error.code}`);
}

beforeAll(async () => {
  sales = await createTestUser(DOMAIN, "sales");
  await insertLead("Olga Paredes", "new");
  await insertLead("Ramiro Sandino", "qualified");
}, 60_000);

beforeEach(async () => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  redirected.to = "";
  jar.clear();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await removeTestData(DOMAIN);
});

async function signIn(): Promise<void> {
  for (const [name, value] of await signedInCookies(sales.email)) {
    jar.set(name, value);
  }
}

async function renderPage(query: Record<string, string>): Promise<string> {
  const { default: LeadsPage } = await import("./page");
  return renderToStaticMarkup(
    await LeadsPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve(query),
    }),
  );
}

describe("/leads", () => {
  it("shows the signed-in member the leads that match the address's query", async () => {
    await signIn();

    const html = await renderPage({ q: MARKER, status: "qualified" });

    expect(html).toContain("Ramiro Sandino");
    expect(html).not.toContain("Olga Paredes");
    expect(html).toContain("Showing 1–1 of 1 leads");
    expect(html).toContain(`value="${MARKER}"`);
  });

  it("sends a request without a session to /login and shows nothing", async () => {
    await expect(renderPage({ q: MARKER })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected.to).toBe("/login");
  });
});

describe("the CRM frame", () => {
  it("shows who is signed in, their role, the Leads link and a Sign out button", async () => {
    await signIn();
    const { default: CrmLayout } = await import("../layout");

    const html = renderToStaticMarkup(
      await CrmLayout({ children: <p>page body</p> }),
    );

    expect(html).toContain(`${sales.email} · Sales`);
    // One <a> carrying both attributes, in whatever order React writes them.
    expect(html).toMatch(
      /<a(?=[^>]*href="\/leads")(?=[^>]*aria-current="page")[^>]*>Leads<\/a>/,
    );
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Sign out<\/button>/);
    expect(html).toContain("<p>page body</p>");
  });

  it("labels an admin as Admin", async () => {
    const admin = await createTestUser(DOMAIN, "admin");
    for (const [name, value] of await signedInCookies(admin.email)) {
      jar.set(name, value);
    }
    const { default: CrmLayout } = await import("../layout");

    const html = renderToStaticMarkup(
      await CrmLayout({ children: <p>page body</p> }),
    );

    expect(html).toContain(`${admin.email} · Admin`);
  });

  it("offers to try again when a CRM page fails to load", async () => {
    const { default: CrmError } = await import("../../error");

    const html = renderToStaticMarkup(
      <CrmError error={new Error("boom")} retry={vi.fn()} />,
    );

    expect(html).toContain("We could not load this page.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("boom");
  });
});
