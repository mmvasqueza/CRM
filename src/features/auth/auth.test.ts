// @vitest-environment node
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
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
// (Mailpit). Only invited, active members get a link (AC8, AC9); everyone gets the same answer at
// the same cost, so neither text nor timing reveals who is a member (AC15, decision #24); the
// link's token is spent only by pressing "Sign in" on /auth/confirm (mail scanners cannot burn it).

vi.mock("server-only", () => ({}));

// One browser's cookies and the client IP, as Next.js would hold them for a request.
const jar = vi.hoisted(() => new Map<string, string>());
const client = vi.hoisted(() => ({ ip: "10.16.0.1" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      if (value === "") jar.delete(name);
      else jar.set(name, value);
    },
  }),
  headers: async () => new Headers({ "x-forwarded-for": client.ip }),
}));

// after() needs a live Next.js request; here it records the work, so a test can show that nothing
// is sent before the answer and run it when it wants.
const scheduled = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    scheduled.push(task);
  },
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
const SALT = `t016-salt-${randomUUID()}`;
const db = testAdminClient();
const users: string[] = [];
const keys: string[] = [];
const logged: string[] = [];
let ipCounter = 0;

function freshIp(): string {
  ipCounter += 1;
  client.ip = `10.16.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
  return client.ip;
}

async function runScheduled(): Promise<void> {
  for (const task of scheduled.splice(0)) await task();
}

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

async function mailTo(email: string): Promise<readonly { ID: string }[]> {
  const { mailpitUrl } = localSupabase();
  const response = await fetch(
    `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
  );
  return (
    ((await response.json()) as { messages?: { ID: string }[] }).messages ?? []
  );
}

async function signInLinkFor(email: string): Promise<URL> {
  const { mailpitUrl } = localSupabase();
  for (let i = 0; i < 20; i++) {
    const [message] = await mailTo(email);
    if (message) {
      const full = (await (
        await fetch(`${mailpitUrl}/api/v1/message/${message.ID}`)
      ).json()) as { HTML: string };
      const href = /href="([^"]+)"/.exec(full.HTML)?.[1];
      if (href) return new URL(href.replaceAll("&amp;", "&"));
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("no sign-in email arrived");
}

async function form(email: string) {
  const { signInKey } = await import("./login");
  keys.push(signInKey("ip", client.ip, SALT));
  keys.push(signInKey("mail", email.trim().toLowerCase(), SALT));
  const { requestSignInLinkAction } = await import("./actions");
  const data = new FormData();
  data.set("email", email);
  return requestSignInLinkAction({ status: "idle", message: "" }, data);
}

/** Presses "Sign in" on /auth/confirm with the link's token; returns where it redirected. */
async function confirm(link: URL): Promise<string> {
  const { confirmSignIn } = await import("./actions");
  const data = new FormData();
  data.set("token_hash", link.searchParams.get("token_hash") ?? "");
  await expect(confirmSignIn(data)).rejects.toThrow("NEXT_REDIRECT");
  return redirected.to;
}

async function sessionUser(): Promise<string | null> {
  const { createServerSupabase } = await import("@/lib/supabase/server");
  const { data } = await (await createServerSupabase()).auth.getUser();
  return data.user?.email ?? null;
}

function outcomes(): string[] {
  return logged.map((line) => String(JSON.parse(line).outcome));
}

beforeAll(() => {
  vi.stubEnv("APP_URL", APP_URL);
  vi.stubEnv("RATE_LIMIT_SALT", SALT);
});

beforeEach(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("RATE_LIMIT_SALT", SALT);
  jar.clear();
  scheduled.length = 0;
  logged.length = 0;
  redirected.to = "";
  freshIp();
  const keep = (line: unknown) => {
    logged.push(String(line));
  };
  vi.spyOn(console, "info").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const id of users) await db.auth.admin.deleteUser(id);
  for (let i = 0; i < keys.length; i += 40) {
    await db
      .from("intake_rate")
      .delete()
      .in("key_hash", keys.slice(i, i + 40));
  }
});

const NEUTRAL = {
  status: "sent",
  message:
    "If this email belongs to an invited member, a sign-in link is on its way. Check your inbox.",
};
const UNAVAILABLE = {
  status: "error",
  message:
    "Sign-in is unavailable right now. Please try again in a few minutes.",
};

describe("asking for a sign-in link", () => {
  it("an invited, active member gets the link and signs in (AC8)", async () => {
    const email = await createMember(true);
    expect(await form(`  ${email.toUpperCase()} `)).toEqual(NEUTRAL);
    // Nothing is sent before the answer.
    expect(scheduled).toHaveLength(1);
    expect(await mailTo(email)).toHaveLength(0);
    await runScheduled();

    const link = await signInLinkFor(email);
    expect(`${link.origin}${link.pathname}`).toBe(`${APP_URL}/auth/confirm`);
    expect(link.searchParams.get("type")).toBe("email");
    expect(await confirm(link)).toBe("/leads");
    expect(await sessionUser()).toBe(email);
  }, 30_000);

  it("a member and a stranger get the same answer and the same deferred work", async () => {
    const member = await createMember(true);
    const stranger = `stranger-${randomUUID()}@${DOMAIN}`;
    expect(await form(member)).toEqual(NEUTRAL);
    freshIp();
    expect(await form(stranger)).toEqual(NEUTRAL);
    expect(scheduled).toHaveLength(2);
    expect(await mailTo(member)).toHaveLength(0);
  }, 30_000);

  it("an unknown email gets the same answer, no email, and no account (AC9)", async () => {
    const email = `stranger-${randomUUID()}@${DOMAIN}`;
    expect(await form(email)).toEqual(NEUTRAL);
    await runScheduled();
    expect(await mailTo(email)).toHaveLength(0);
    const { data } = await db.auth.admin.listUsers({ perPage: 1000 });
    expect(data.users.some((user) => user.email === email)).toBe(false);
  }, 30_000);

  it("a deactivated member gets the same answer and no email (AC15)", async () => {
    const email = await createMember(false);
    expect(await form(email)).toEqual(NEUTRAL);
    await runScheduled();
    expect(await mailTo(email)).toHaveLength(0);
  }, 30_000);

  it.each(["", "not-an-email", "a@b"])(
    "a malformed email %j is refused as a field error, nothing scheduled",
    async (email) => {
      expect(await form(email)).toEqual({
        status: "invalid",
        message: "Enter a valid email address.",
      });
      expect(scheduled).toHaveLength(0);
    },
  );
});

describe("limits (decision #24)", () => {
  it("one source gets 5 requests in 10 minutes; the 6th answers the same and schedules nothing", async () => {
    for (let i = 0; i < 5; i++) {
      expect(await form(`any-${randomUUID()}@${DOMAIN}`)).toEqual(NEUTRAL);
    }
    expect(scheduled).toHaveLength(5);
    expect(await form(`any-${randomUUID()}@${DOMAIN}`)).toEqual(NEUTRAL);
    expect(scheduled).toHaveLength(5);
    expect(outcomes()).toContain("SIGN_IN_RATE_LIMITED");
    freshIp();
    await form(`any-${randomUUID()}@${DOMAIN}`);
    expect(scheduled).toHaveLength(6);
  }, 30_000);

  it("a stranger hammering a member's address cannot lock the member out", async () => {
    const email = await createMember(true);
    for (let i = 0; i < 6; i++) await form(email);
    scheduled.length = 0; // the stranger's requests never run: only their source is used up
    freshIp();
    expect(await form(email)).toEqual(NEUTRAL);
    await runScheduled();
    expect(await signInLinkFor(email)).toBeInstanceOf(URL);
  }, 30_000);

  it("limits links actually sent to one address: 5 per 10 minutes", async () => {
    const email = await createMember(true);
    for (let i = 0; i < 6; i++) {
      freshIp();
      await form(email);
    }
    await runScheduled();
    expect(outcomes().filter((o) => o === "SIGN_IN_MAIL_LIMITED")).toHaveLength(
      1,
    );
  }, 60_000);

  it("keys the limits on salted hashes, never on the email or IP itself", async () => {
    const email = `salted-${randomUUID()}@${DOMAIN}`;
    const { signInKey } = await import("./login");
    await form(email);
    const { data } = await db
      .from("intake_rate")
      .select("key_hash")
      .eq("key_hash", signInKey("ip", client.ip, SALT));
    expect(data).toHaveLength(1);
    expect(signInKey("ip", client.ip, SALT)).not.toBe(
      signInKey("ip", client.ip, `${SALT}-other`),
    );
  });

  it("says sign-in is unavailable, and sends nothing, when its salt is missing", async () => {
    vi.stubEnv("RATE_LIMIT_SALT", "");
    expect(await form(`x-${randomUUID()}@${DOMAIN}`)).toEqual(UNAVAILABLE);
    expect(scheduled).toHaveLength(0);
  });

  it("says sign-in is unavailable, and sends nothing, when the database cannot be reached", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:9");
    expect(await form(`x-${randomUUID()}@${DOMAIN}`)).toEqual(UNAVAILABLE);
    expect(scheduled).toHaveLength(0);
  }, 20_000);
});

describe("the confirm step", () => {
  it("opening the link shows a Sign in button and spends nothing (mail scanners cannot burn it)", async () => {
    const email = await createMember(true);
    await form(email);
    await runScheduled();
    const link = await signInLinkFor(email);
    const { default: ConfirmPage } = await import("@/app/auth/confirm/page");
    const html = renderToStaticMarkup(
      await ConfirmPage({
        searchParams: Promise.resolve(
          Object.fromEntries(link.searchParams.entries()),
        ),
      }),
    );
    expect(html).toContain(">Sign in</button>");
    expect(html).toContain('name="token_hash"');
    // Opening the page (a scanner) spent nothing: pressing the button still signs in.
    expect(await confirm(link)).toBe("/leads");
  }, 30_000);

  it.each([
    [{}],
    [{ token_hash: "x", type: "recovery" }],
    [{ code: "old-link" }],
  ])("shows the generic refusal and no button for %j", async (params) => {
    const { default: ConfirmPage } = await import("@/app/auth/confirm/page");
    const html = renderToStaticMarkup(
      await ConfirmPage({ searchParams: Promise.resolve(params) }),
    );
    expect(html).not.toContain("<button");
    expect(html).toContain('role="alert"');
    expect(html).toContain(
      "We could not sign you in. Ask an admin for an invitation.",
    );
  });

  it("refuses a member deactivated after the link was sent, and leaves them signed out (AC15)", async () => {
    const email = await createMember(true);
    await form(email);
    await runScheduled();
    const link = await signInLinkFor(email);
    await db.from("members").update({ active: false }).eq("email", email);
    expect(await confirm(link)).toBe("/login?error=refused");
    expect(await sessionUser()).toBeNull();
  }, 30_000);

  it.each([
    ["a forged token", randomUUID()],
    ["an empty token", ""],
  ])("refuses %s with the generic message", async (_label, token) => {
    const link = new URL(
      `${APP_URL}/auth/confirm?token_hash=${token}&type=email`,
    );
    expect(await confirm(link)).toBe("/login?error=refused");
    expect(await sessionUser()).toBeNull();
  });
});

describe("signing out", () => {
  it("ends the session and goes to the sign-in page", async () => {
    const email = await createMember(true);
    await form(email);
    await runScheduled();
    await confirm(await signInLinkFor(email));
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
