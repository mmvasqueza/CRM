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
} from "../../../../../tests/support/auth";
import {
  appEnvForLocalSupabase,
  testAdminClient,
} from "../../../../../tests/support/local-supabase";

// T020 — /leads/[id] wired to the real local Supabase: a member sees the lead with its enquiries;
// an id that is unknown or malformed gets the "no such lead" screen; a signed-out request goes to
// sign in.

vi.mock("server-only", () => ({}));
// Each test signs in for real and renders the page module on first use.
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

const navigation = vi.hoisted(() => ({ redirectedTo: "", notFound: 0 }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    navigation.redirectedTo = to;
    throw new Error("NEXT_REDIRECT");
  },
  notFound: () => {
    navigation.notFound += 1;
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const DOMAIN = "t020-page.example.com";
let sales: TestUser;
let leadId: string;

beforeAll(async () => {
  sales = await createTestUser(DOMAIN, "sales");
  const at = new Date().toISOString();
  const db = testAdminClient();
  const { data, error } = await db
    .from("leads")
    .insert({
      email_normalized: `ines.${randomUUID().slice(0, 6)}@${DOMAIN}`,
      name: "Inés Robleto",
      company: "Cooperativa Robleto",
      language: "es",
      consent_at: at,
      consent_version: "v1",
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`test setup failed: ${error?.code}`);
  leadId = data.id as string;
  const enquiry = await db.from("enquiries").insert({
    lead_id: leadId,
    channel: "website",
    name: "Inés Robleto",
    company: "Cooperativa Robleto",
    challenge: "Necesitamos controlar inventario de café.",
    language: "es",
    consent_at: at,
    consent_version: "v1",
  });
  if (enquiry.error)
    throw new Error(`test setup failed: ${enquiry.error.code}`);
}, 60_000);

beforeEach(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  navigation.redirectedTo = "";
  navigation.notFound = 0;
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

async function renderLead(id: string): Promise<string> {
  const { default: LeadPage } = await import("./page");
  return renderToStaticMarkup(
    await LeadPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({}),
    }),
  );
}

describe("/leads/[id]", () => {
  it("shows a signed-in member the lead with its enquiries", async () => {
    await signIn();

    const html = await renderLead(leadId);

    expect(html).toContain("Inés Robleto");
    expect(html).toContain("Necesitamos controlar inventario de café.");
    expect(html).toContain("Enquiries (1)");
    // T021: the actions panel, for this sales member on an unassigned lead.
    expect(html).toMatch(/<aside[^>]*aria-labelledby="actions-heading"/);
    expect(html).toContain("Claim this lead");
    expect(html).not.toContain("Delete lead");
  });

  it("sends the member list to the panel only for admins, never to a sales member", async () => {
    await signIn();
    const { default: LeadPage } = await import("./page");

    const page = (await LeadPage({
      params: Promise.resolve({ id: leadId }),
      searchParams: Promise.resolve({}),
    })) as { props: { panel: { props: { members: unknown[] } } } };

    expect(page.props.panel.props.members).toEqual([]);
  });

  it("gives an admin the member list, so the Owner choice works (L262)", async () => {
    const admin = await createTestUser(DOMAIN, "admin");
    for (const [name, value] of await signedInCookies(admin.email)) {
      jar.set(name, value);
    }
    const { default: LeadPage } = await import("./page");

    const page = (await LeadPage({
      params: Promise.resolve({ id: leadId }),
      searchParams: Promise.resolve({}),
    })) as {
      props: { panel: { props: { members: { email: string }[] } } };
    };

    expect(page.props.panel.props.members.map((m) => m.email)).toEqual(
      expect.arrayContaining([admin.email, sales.email]),
    );
  });

  it.each([randomUUID(), "not-a-uuid"])(
    "shows the “no such lead” screen for %s",
    async (id) => {
      await signIn();

      await expect(renderLead(id)).rejects.toThrow("NEXT_NOT_FOUND");
      expect(navigation.notFound).toBe(1);
    },
  );

  it("shows the error screen, never “no such lead”, when the database fails (L252)", async () => {
    await signIn();
    const realFetch = globalThis.fetch;
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        return url.includes("/rest/v1/leads")
          ? Promise.resolve(
              Response.json(
                { code: "57P01", message: "down" },
                { status: 500 },
              ),
            )
          : realFetch(input, init);
      });
    try {
      await expect(renderLead(leadId)).rejects.toMatchObject({
        code: "57P01",
      });
      expect(navigation.notFound).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("sends a request without a session to /login and shows nothing", async () => {
    await expect(renderLead(leadId)).rejects.toThrow("NEXT_REDIRECT");
    expect(navigation.redirectedTo).toBe("/login");
  });

  it("explains a lead that no longer exists and leads back to the list", async () => {
    const { default: LeadNotFound } = await import("./not-found");

    const html = renderToStaticMarkup(<LeadNotFound />);

    expect(html).toContain("This lead no longer exists.");
    expect(html).toMatch(/<a[^>]*href="\/leads"[^>]*>← All leads<\/a>/);
  });
});
