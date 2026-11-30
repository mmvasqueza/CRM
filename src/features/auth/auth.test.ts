// @vitest-environment node
import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  appEnvForLocalSupabase,
  localSupabase,
  testAdminClient,
} from "../../../tests/support/local-supabase";

// T016 — sign-in by magic link, end to end against the real local Supabase and its mail catcher
// (Mailpit): only invited, active members get a link (AC8, AC9); everyone else gets the very same
// answer and no email, so the page never reveals who is a member (spec: generic refusal, AC15).

vi.mock("server-only", () => ({}));

// The request's cookies, as Next.js would hold them for one browser.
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

const DOMAIN = "t016.example.com";
const APP_URL = "http://127.0.0.1:3000";
const db = testAdminClient();
const users: string[] = [];

async function createMember(active: boolean): Promise<string> {
  const email = `member-${randomUUID()}@${DOMAIN}`;
  const created = await db.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (created.error || !created.data.user) {
    throw new Error("test setup failed: could not create the user");
  }
  users.push(created.data.user.id);
  const { error } = await db
    .from("members")
    .insert({ user_id: created.data.user.id, email, role: "sales", active });
  if (error) throw new Error(`test setup failed: ${error.code}`);
  return email;
}

interface MailpitMessage {
  readonly ID: string;
}

async function mailTo(email: string): Promise<readonly MailpitMessage[]> {
  const { mailpitUrl } = localSupabase();
  const response = await fetch(
    `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
  );
  const body = (await response.json()) as { messages?: MailpitMessage[] };
  return body.messages ?? [];
}

async function signInLinkFor(email: string): Promise<string> {
  const { mailpitUrl } = localSupabase();
  for (let i = 0; i < 20; i++) {
    const [message] = await mailTo(email);
    if (message) {
      const full = (await (
        await fetch(`${mailpitUrl}/api/v1/message/${message.ID}`)
      ).json()) as { Text: string };
      const link = /(http\S+\/auth\/v1\/verify\?\S+?)(?=\s|\)|$)/.exec(
        full.Text,
      )?.[1];
      if (link) return link;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("no sign-in email arrived");
}

/** Opens the emailed link like a browser and returns the CRM callback it redirects to. */
async function followLink(link: string): Promise<URL> {
  const response = await fetch(link, { redirect: "manual" });
  const location = response.headers.get("location");
  if (!location) throw new Error("the link did not redirect");
  return new URL(location);
}

async function form(email: string) {
  const { requestSignInLinkAction } = await import("./actions");
  const data = new FormData();
  data.set("email", email);
  return requestSignInLinkAction({ status: "idle", message: "" }, data);
}

async function callback(url: URL): Promise<Response> {
  const { GET } = await import("@/app/auth/callback/route");
  return GET(new Request(url));
}

async function sessionUser(): Promise<string | null> {
  const { createServerSupabase } = await import("@/lib/supabase/server");
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  return data.user?.email ?? null;
}

beforeAll(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("APP_URL", APP_URL);
});

beforeEach(() => {
  jar.clear();
  redirected.to = "";
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const id of users) await db.auth.admin.deleteUser(id);
});

const NEUTRAL = {
  status: "sent",
  message:
    "If this email belongs to an invited member, a sign-in link is on its way. Check your inbox.",
};

describe("asking for a sign-in link", () => {
  it("an invited, active member gets the link and signs in (AC8)", async () => {
    const email = await createMember(true);

    expect(await form(`  ${email.toUpperCase()} `)).toEqual(NEUTRAL);
    const link = await signInLinkFor(email);

    const target = await followLink(link);
    expect(`${target.origin}${target.pathname}`).toBe(
      `${APP_URL}/auth/callback`,
    );
    const response = await callback(target);
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe(
      "/leads",
    );
    expect(await sessionUser()).toBe(email);
  }, 30_000);

  it("an unknown email gets the same answer, no email, and no account (AC9)", async () => {
    const email = `stranger-${randomUUID()}@${DOMAIN}`;
    expect(await form(email)).toEqual(NEUTRAL);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await mailTo(email)).toHaveLength(0);
    const { data } = await db.auth.admin.listUsers({ perPage: 1000 });
    expect(data.users.some((user) => user.email === email)).toBe(false);
  }, 30_000);

  it("a deactivated member gets the same answer and no email (AC15)", async () => {
    const email = await createMember(false);
    expect(await form(email)).toEqual(NEUTRAL);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await mailTo(email)).toHaveLength(0);
  }, 30_000);

  it.each(["", "not-an-email", "a@b"])(
    "a malformed email %j is refused as a field error, nothing sent",
    async (email) => {
      expect(await form(email)).toEqual({
        status: "invalid",
        message: "Enter a valid email address.",
      });
    },
  );
});

describe("the callback", () => {
  it("refuses a member deactivated after the link was sent, and leaves them signed out (AC15)", async () => {
    const email = await createMember(true);
    await form(email);
    const link = await signInLinkFor(email);
    await db.from("members").update({ active: false }).eq("email", email);

    const response = await callback(await followLink(link));
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBe("refused");
    expect(await sessionUser()).toBeNull();
  }, 30_000);

  it.each([
    ["no code", `${APP_URL}/auth/callback`],
    ["a forged code", `${APP_URL}/auth/callback?code=${randomUUID()}`],
  ])("refuses %s with the generic message", async (_label, url) => {
    const response = await callback(new URL(url));
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBe("refused");
    expect(await sessionUser()).toBeNull();
  });

  it("never redirects anywhere but this app, whatever the request says", async () => {
    // The request arrives on a foreign host (a forged Host header): redirects still use APP_URL.
    const response = await callback(
      new URL(
        "https://evil.example/auth/callback?code=x&next=https://evil.example",
      ),
    );
    expect(response.headers.get("location")?.startsWith(APP_URL)).toBe(true);
  });
});

describe("signing out", () => {
  it("ends the session and goes to the sign-in page", async () => {
    const email = await createMember(true);
    await form(email);
    await callback(await followLink(await signInLinkFor(email)));
    expect(await sessionUser()).toBe(email);

    const { signOut } = await import("./actions");
    await expect(signOut()).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected.to).toBe("/login");
    expect(await sessionUser()).toBeNull();
  }, 30_000);
});

describe("the refusal message", () => {
  it("is the one generic sentence for every refusal", async () => {
    const { SIGN_IN_REFUSED } = await import("./messages");
    expect(SIGN_IN_REFUSED).toBe(
      "We could not sign you in. Ask an admin for an invitation.",
    );
  });
});
