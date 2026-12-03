// @vitest-environment node
import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { AuthClient } from "@supabase/supabase-js";
import {
  getRedirectUrl,
  unstable_doesMiddlewareMatch,
} from "next/experimental/testing/server";
import { NextRequest, type NextResponse } from "next/server";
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
  appEnvForLocalSupabase,
  localSupabase,
  testAdminClient,
} from "../tests/support/local-supabase";
import { config, proxy } from "./proxy";

// T017 — the proxy guard for the CRM pages (AC7), against the real local Supabase. A request to
// /leads*, /members* or /alerts* goes through only with a live session of an ACTIVE member; every
// other request is sent to /login with an empty body, so no lead data can leak. The guard is a
// convenience, not the security boundary (plan §2: RLS is), but it must still fail closed.

const DOMAIN = "t017.example.com";
// localhost, not 127.0.0.1: Next's NextURL writes the loopback IP as "localhost", and the redirect
// must stay on the request's own host.
const ORIGIN = "http://localhost:3000";
const db = testAdminClient();
const users: string[] = [];
const outcomes: string[] = [];

// Each entry is recorded as "OUTCOME" or "OUTCOME:code".
vi.mock("@/lib/log", () => {
  const record = ({
    outcome = "",
    code,
  }: {
    outcome?: string;
    code?: string;
  }) => outcomes.push(code ? `${outcome}:${code}` : outcome);
  return { log: { info: record, error: record } };
});

type Jar = Map<string, string>;

async function createUser(member: "active" | "inactive" | "none") {
  const email = `user-${randomUUID()}@${DOMAIN}`;
  const created = await db.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (created.error || !created.data.user) {
    throw new Error("test setup failed: could not create the user");
  }
  const userId = created.data.user.id;
  users.push(userId);
  if (member !== "none") {
    const { error } = await db.from("members").insert({
      user_id: userId,
      email,
      role: "sales",
      active: member === "active",
    });
    if (error) throw new Error(`test setup failed: ${error.code}`);
  }
  return { email, userId };
}

/** A browser's cookies after a real sign-in (the same token-hash exchange /auth/confirm uses). */
async function signedInCookies(email: string): Promise<Jar> {
  const link = await db.auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw new Error("test setup failed: no sign-in link");
  const jar: Jar = new Map();
  const { url, publishableKey } = localSupabase();
  const browser = createServerClient(url, publishableKey, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => {
        for (const { name, value } of list) {
          if (value === "") jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
  const { error } = await browser.auth.verifyOtp({
    token_hash: link.data.properties.hashed_token,
    type: "email",
  });
  if (error || jar.size === 0) throw new Error("test setup failed: no session");
  return jar;
}

function sessionIn(jar: Jar): { access_token: string; expires_at: number } {
  const [value] = [...jar.values()];
  if (jar.size !== 1 || !value) throw new Error("expected one session cookie");
  return JSON.parse(
    Buffer.from(value.replace(/^base64-/, ""), "base64url").toString("utf8"),
  ) as { access_token: string; expires_at: number };
}

/** The same session split into two chunk cookies (name.0, name.1), as Supabase stores large ones. */
function chunked(jar: Jar): Jar {
  const [[name, value]] = [...jar] as [[string, string]];
  const half = Math.ceil(value.length / 2);
  return new Map([
    [`${name}.0`, value.slice(0, half)],
    [`${name}.1`, value.slice(half)],
  ]);
}

/** Marks the access token as expired, so the next read must refresh it. Returns the cookie name. */
function expireSession(jar: Jar): string {
  const [name] = [...jar.keys()] as [string];
  const session = sessionIn(jar);
  session.expires_at = Math.floor(Date.now() / 1000) - 60;
  jar.set(
    name,
    `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
  );
  return name;
}

/** The one refreshed session cookie the response writes back; fails the test when there is none. */
function freshCookieValue(response: NextResponse, name: string): string {
  const written = response.headers
    .getSetCookie()
    .filter((line) => line.startsWith(`${name}=`) && !/Max-Age=0/i.test(line));
  expect(written).toHaveLength(1);
  return written[0]!.slice(name.length + 1).split(";")[0]!;
}

/** Makes every request to Supabase whose URL contains `path` fail with a 500. */
function failRequestsTo(path: string): void {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes(path)) {
      return Promise.resolve(
        Response.json({ code: "57P01", message: "down" }, { status: 500 }),
      );
    }
    return realFetch(input, init);
  });
}

function request(path: string, jar?: Jar): NextRequest {
  const cookie = jar
    ? [...jar].map(([name, value]) => `${name}=${value}`).join("; ")
    : undefined;
  return new NextRequest(`${ORIGIN}${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

function passedThrough(response: NextResponse): boolean {
  return (
    response.headers.get("x-middleware-next") === "1" &&
    response.headers.get("location") === null
  );
}

async function expectSentToLogin(response: NextResponse, search = "") {
  expect(response.status).toBe(307);
  expect(getRedirectUrl(response)).toBe(`${ORIGIN}/login${search}`);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.text()).toBe("");
}

beforeEach(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  outcomes.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const id of users) {
    await db.from("members").delete().eq("user_id", id);
    await db.auth.admin.deleteUser(id);
  }
});

describe("which paths the guard runs on", () => {
  it.each([
    "/leads",
    "/leads/",
    "/leads/0b0e5d8c-6f2a-4c55-9b7a-3f1d2a9e4c10",
    "/members",
    "/members/invite",
    "/alerts",
    "/alerts/failed/older",
  ])("guards %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  });

  it.each([
    "/",
    "/login",
    "/auth/confirm",
    "/api/leads",
    "/api/alerts/dispatch",
    "/leadsx",
    "/membership",
    "/_next/static/chunks/app.js",
  ])("leaves %s alone (public pages, the intake and static files)", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
  });
});

describe("a request without a session", () => {
  it.each(["/leads", "/leads/123", "/members", "/alerts"])(
    "to %s is sent to /login with an empty body",
    async (path) => {
      await expectSentToLogin(await proxy(request(path)));
    },
  );

  it("does not carry the address's query (it may hold a search for a person) to /login", async () => {
    const response = await proxy(
      request("/leads?q=jane%40example.com&status=new"),
    );

    await expectSentToLogin(response);
  });

  it("is sent to /login when the session cookie is forged", async () => {
    const forged: Jar = new Map([
      [
        // Supabase's own name for the session cookie of this project.
        `sb-${new URL(localSupabase().url).hostname.split(".")[0]}-auth-token`,
        `base64-${Buffer.from(
          JSON.stringify({
            access_token: "not-a-real-token",
            refresh_token: "nope",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            token_type: "bearer",
            user: { id: randomUUID() },
          }),
        ).toString("base64url")}`,
      ],
    ]);

    await expectSentToLogin(await proxy(request("/leads", forged)));
  });
});

describe("a signed-in person", () => {
  it("who is an active member reaches the page", async () => {
    const { email } = await createUser("active");
    const jar = await signedInCookies(email);

    const response = await proxy(request("/leads/42?page=2", jar));

    expect(passedThrough(response)).toBe(true);
  });

  it("who has been deactivated is signed out and refused", async () => {
    const { email } = await createUser("inactive");
    const jar = await signedInCookies(email);

    const response = await proxy(request("/members", jar));

    await expectSentToLogin(response, "?error=refused");
    const cleared = response.headers
      .getSetCookie()
      .filter((line) => line.startsWith("sb-") && /Max-Age=0/i.test(line));
    expect(cleared.length).toBeGreaterThan(0);
    expect(outcomes).toContain("PROXY_REFUSED");
    // The session is ended on the server too, so a copy of the old cookie is worthless.
    const { error } = await db.auth.getUser(sessionIn(jar).access_token);
    expect(error).not.toBeNull();
  });

  it("who is not a member at all is refused the same way", async () => {
    const { email } = await createUser("none");
    const jar = await signedInCookies(email);

    await expectSentToLogin(
      await proxy(request("/alerts", jar)),
      "?error=refused",
    );
  });

  it("whose session was revoked elsewhere is sent to /login", async () => {
    const { email } = await createUser("active");
    const jar = await signedInCookies(email);
    // Signing out everywhere ends the session on the server; the browser's token is still unexpired.
    const { error } = await db.auth.admin.signOut(
      sessionIn(jar).access_token,
      "global",
    );
    expect(error).toBeNull();

    await expectSentToLogin(await proxy(request("/leads", jar)));
  });

  it("who has been deactivated loses the session cookies even when the sign-out call throws", async () => {
    const { email } = await createUser("inactive");
    // A large session is split by Supabase into sb-…-auth-token.0, .1, …: every part must go.
    const jar = chunked(await signedInCookies(email));
    vi.spyOn(AuthClient.prototype, "signOut").mockRejectedValue(
      new Error("auth server unreachable"),
    );

    const response = await proxy(request("/members", jar));

    await expectSentToLogin(response, "?error=refused");
    expect([...jar.keys()].map((name) => name.slice(-2))).toEqual([".0", ".1"]);
    for (const name of jar.keys()) {
      expect(
        response.headers
          .getSetCookie()
          .some(
            (line) => line.startsWith(`${name}=;`) && /Max-Age=0/i.test(line),
          ),
      ).toBe(true);
    }
  });

  it("whose access token has expired gets a fresh session written back", async () => {
    const { email } = await createUser("active");
    const jar = await signedInCookies(email);
    const name = expireSession(jar);

    const response = await proxy(request("/leads", jar));

    expect(passedThrough(response)).toBe(true);
    const fresh = freshCookieValue(response, name);
    // The page behind the guard reads the fresh session, not the expired one it came in with.
    expect(response.headers.get("x-middleware-request-cookie")).toContain(
      `${name}=${fresh}`,
    );
    // A response that carries session tokens must never be kept by a shared cache.
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
  });

  it("whose access token has expired keeps the fresh session even when sent to /login", async () => {
    const { email } = await createUser("active");
    const jar = await signedInCookies(email);
    const name = expireSession(jar);
    failRequestsTo("/rest/v1/members");

    const response = await proxy(request("/leads", jar));

    await expectSentToLogin(response);
    // Supabase rotates the refresh token: dropping the new one would leave the browser holding a
    // used token, and reusing it can end the whole session.
    freshCookieValue(response, name);
  });
});

describe("when something is wrong, the guard fails closed", () => {
  it("sends everyone to /login when the Supabase settings are missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");

    await expectSentToLogin(await proxy(request("/leads")));
    expect(outcomes).toContain("PROXY_UNAVAILABLE");
  });

  it("sends an active member to /login, still signed in, when the members lookup fails", async () => {
    const { email } = await createUser("active");
    const jar = await signedInCookies(email);
    failRequestsTo("/rest/v1/members");

    const response = await proxy(request("/leads", jar));

    await expectSentToLogin(response);
    expect(
      response.headers.getSetCookie().filter((line) => /Max-Age=0/i.test(line)),
    ).toEqual([]);
    // The database's own error code is kept: it is what tells an outage from a bad query.
    expect(outcomes).toContain("PROXY_UNAVAILABLE:57P01");
  });
});
