// @vitest-environment node
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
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
  createTestUser,
  KEEPER_ADMIN_EMAIL,
  removeTestData,
  signedInClient,
  signedInCookies,
  type TestUser,
} from "../../../../tests/support/auth";
import {
  appEnvForLocalSupabase,
  localSupabase,
  testAdminClient,
} from "../../../../tests/support/local-supabase";
import {
  changeRole,
  inviteMember,
  listTeam,
  MEMBER_MESSAGES,
  setActive,
} from "./members";

// T022 — managing the team, against the real local Supabase and its mail catcher (Mailpit).
// Invites, roles and deactivation are admin-only (AC8); a deactivated member can no longer sign
// in and keeps their leads (AC15); the CRM never loses its last active admin (AC27); an invitation
// can be sent again (AC28; its link expires after 24 h, supabase/config.jsonc otp_expiry).

vi.mock("server-only", () => ({}));
vi.setConfig({ testTimeout: 30_000 });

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

const navigation = vi.hoisted(() => ({ redirectedTo: "" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    navigation.redirectedTo = to;
    throw new Error("NEXT_REDIRECT");
  },
}));

const revalidated = vi.hoisted(() => [] as string[]);
vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => revalidated.push(path),
}));

const outcomes = vi.hoisted(() => [] as string[]);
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

/** Makes the Supabase calls whose URL contains `path` (and, if given, use `method`) fail. */
function failRequests(path: string, body: object, method?: string) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const verb =
      (input instanceof Request ? input.method : init?.method) ?? "GET";
    return url.includes(path) && (!method || verb.toUpperCase() === method)
      ? Promise.resolve(Response.json(body, { status: 500 }))
      : realFetch(input, init);
  });
}

const DOMAIN = "t022.example.com";
const APP_URL = "http://127.0.0.1:3000";
const db = testAdminClient();

let admin: TestUser;
let sales: TestUser;
let asAdmin: SupabaseClient;
let asSales: SupabaseClient;

const newEmail = () => `invitee-${randomUUID().slice(0, 8)}@${DOMAIN}`;

async function memberByEmail(email: string) {
  const { data } = await db
    .from("members")
    .select("user_id, role, active, invited_at")
    .eq("email", email)
    .maybeSingle();
  return data as {
    user_id: string;
    role: string;
    active: boolean;
    invited_at: string | null;
  } | null;
}

/**
 * The "last admin" cases only mean something when this suite's admin really is the only active
 * admin. Any other admin in the database (demo data, leftovers) would let the demotion through
 * and leave every later test signed in as a demoted admin (owner audit 2026-12-02, T031): so the
 * test stops here, before touching its own admin, and says why.
 */
async function expectOnlyActiveAdmin(email: string): Promise<void> {
  const { data, error } = await db
    .from("members")
    .select("email")
    .eq("role", "admin")
    .eq("active", true);
  if (error) throw new Error(`test read failed: ${error.code}`);
  const others = (data ?? []).filter((row) => row.email !== email).length;
  if (others > 0) {
    throw new Error(
      `test precondition failed: ${others} other active admin(s) in the local database — run \`npx supabase db reset\``,
    );
  }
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

/** Waits until `count` emails reached the address; returns the newest one's sign-in link. */
async function linkSentTo(email: string, count = 1): Promise<URL> {
  const { mailpitUrl } = localSupabase();
  for (let i = 0; i < 40; i++) {
    const messages = await mailTo(email);
    if (messages.length >= count && messages[0]) {
      const full = (await (
        await fetch(`${mailpitUrl}/api/v1/message/${messages[0].ID}`)
      ).json()) as { HTML: string };
      const href = /href="([^"]+)"/.exec(full.HTML)?.[1];
      if (href) return new URL(href.replaceAll("&amp;", "&"));
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("no invitation email arrived");
}

beforeAll(async () => {
  admin = await createTestUser(DOMAIN, "admin");
  sales = await createTestUser(DOMAIN, "sales");
  asAdmin = await signedInClient(admin.email);
  asSales = await signedInClient(sales.email);
}, 60_000);

beforeEach(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("APP_URL", APP_URL);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await removeTestData(DOMAIN);
});

describe("the plan's messages", () => {
  it("are exactly the words the plan promises", () => {
    expect(MEMBER_MESSAGES).toMatchObject({
      LAST_ADMIN: "The CRM needs at least one active admin.",
      ALREADY_MEMBER: "This person is already a member.",
      INVALID: "Enter a valid email and role.",
      FORBIDDEN: "Only an admin can manage members.",
    });
  });
});

describe("inviteMember", () => {
  it("creates an invited member with the chosen role and emails them a sign-in link (AC8)", async () => {
    const email = newEmail();

    const result = await inviteMember(
      asAdmin,
      ` ${email.toUpperCase()} `,
      "sales",
    );

    expect(result).toEqual({
      success: true,
      data: { message: `Invitation sent to ${email}.` },
      error: null,
    });
    const member = await memberByEmail(email);
    expect(member).toMatchObject({ role: "sales", active: true });
    expect(member?.invited_at).not.toBeNull();
    const link = await linkSentTo(email);
    expect(`${link.origin}${link.pathname}`).toBe(`${APP_URL}/auth/confirm`);
    expect(link.searchParams.get("type")).toBe("email");
    expect(link.searchParams.get("token_hash")).toBeTruthy();
  });

  it("sends a new link when an invited person has not signed in yet (AC28)", async () => {
    const email = newEmail();
    await inviteMember(asAdmin, email, "sales");
    await linkSentTo(email, 1);
    // Supabase refuses a second link to one address within its cooldown (auth.email
    // max_frequency: 1 s locally, 60 s by default); an admin re-invites well after that.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const first = await memberByEmail(email);

    const again = await inviteMember(asAdmin, email, "sales");

    expect(again.data?.message).toBe(`Invitation sent again to ${email}.`);
    await linkSentTo(email, 2);
    const second = await memberByEmail(email);
    expect(second?.user_id).toBe(first?.user_id);
    expect(Date.parse(second?.invited_at ?? "")).toBeGreaterThan(
      Date.parse(first?.invited_at ?? ""),
    );
  });

  it("refuses someone who is already a signed-in member", async () => {
    const result = await inviteMember(asAdmin, sales.email, "admin");

    expect(result.error).toEqual({
      code: "ALREADY_MEMBER",
      message: "This person is already a member.",
    });
    expect((await memberByEmail(sales.email))?.role).toBe("sales");
  });

  it.each([
    ["no email", "", "sales"],
    ["a malformed email", "not-an-email", "sales"],
    ["an unknown role", "someone@t022.example.com", "owner"],
  ])("refuses %s without touching anything", async (_what, email, role) => {
    const spy = vi.spyOn(globalThis, "fetch");
    try {
      const result = await inviteMember(asAdmin, email, role);
      expect(result.error).toEqual({
        code: "INVALID",
        message: "Enter a valid email and role.",
      });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("reuses an existing sign-in account that has no member row (someone invited back)", async () => {
    const former = await createTestUser(DOMAIN, "none");

    const result = await inviteMember(asAdmin, former.email, "sales");

    expect(result.data?.message).toBe(`Invitation sent to ${former.email}.`);
    expect((await memberByEmail(former.email))?.user_id).toBe(former.userId);
  });

  it("does not re-invite a deactivated member", async () => {
    const email = newEmail();
    await inviteMember(asAdmin, email, "sales");
    const member = await memberByEmail(email);
    await setActive(asAdmin, member?.user_id as string, false);

    const result = await inviteMember(asAdmin, email, "sales");

    expect(result.error?.code).toBe("ALREADY_MEMBER");
  });

  it("says to try again when the sign-in link cannot be sent (Supabase's per-address cooldown)", async () => {
    const email = newEmail();
    await inviteMember(asAdmin, email, "sales");

    // A second link to the same address within the cooldown is refused by Supabase.
    const result = await inviteMember(asAdmin, email, "sales");

    expect(result.error).toEqual({
      code: "UNAVAILABLE",
      message: "That did not work. Please try again in a moment.",
    });
  });

  it("trusts only refusals raised by the member functions (P0001), never look-alike text", async () => {
    const member = await createTestUser(DOMAIN, "sales");
    const realFetch = globalThis.fetch;
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        return url.includes("/rest/v1/rpc/set_member_role")
          ? Promise.resolve(
              Response.json(
                { code: "57P01", message: "LAST_ADMIN" },
                { status: 500 },
              ),
            )
          : realFetch(input, init);
      });
    try {
      expect(
        (await changeRole(asAdmin, member.userId, "admin")).error?.code,
      ).toBe("UNAVAILABLE");
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses a sales member: nobody is created and no email is sent", async () => {
    const email = newEmail();

    const result = await inviteMember(asSales, email, "sales");

    expect(result.error).toEqual({
      code: "FORBIDDEN",
      message: "Only an admin can manage members.",
    });
    expect(await memberByEmail(email)).toBeNull();
    expect(await mailTo(email)).toEqual([]);
  });
});

describe("changeRole", () => {
  it("lets an admin promote and demote a member", async () => {
    const member = await createTestUser(DOMAIN, "sales");

    expect(
      (await changeRole(asAdmin, member.userId, "admin")).data?.message,
    ).toBe("Role changed to Admin.");
    expect((await memberByEmail(member.email))?.role).toBe("admin");
    expect(
      (await changeRole(asAdmin, member.userId, "sales")).data?.message,
    ).toBe("Role changed to Sales.");
  });

  it("refuses to demote the last active admin (AC27)", async () => {
    // Make this suite's admin the only active admin for a moment: demote the keeper, then try.
    const keeper = await memberByEmail(KEEPER_ADMIN_EMAIL);
    if (!keeper) throw new Error("test setup failed: no keeper admin");
    expect((await changeRole(asAdmin, keeper.user_id, "sales")).success).toBe(
      true,
    );
    try {
      await expectOnlyActiveAdmin(admin.email);
      const result = await changeRole(asAdmin, admin.userId, "sales");
      expect(result.error).toEqual({
        code: "LAST_ADMIN",
        message: "The CRM needs at least one active admin.",
      });
      expect((await memberByEmail(admin.email))?.role).toBe("admin");
    } finally {
      await changeRole(asAdmin, keeper.user_id, "admin");
    }
  });

  it("refuses a sales member, and an unknown role or member id", async () => {
    const member = await createTestUser(DOMAIN, "sales");

    expect(
      (await changeRole(asSales, member.userId, "admin")).error?.code,
    ).toBe("FORBIDDEN");
    expect(
      (await changeRole(asAdmin, member.userId, "owner")).error?.code,
    ).toBe("INVALID");
    expect((await changeRole(asAdmin, "nobody", "admin")).error?.code).toBe(
      "INVALID",
    );
    expect((await memberByEmail(member.email))?.role).toBe("sales");
  });
});

describe("setActive", () => {
  it("deactivates a member: they cannot sign in, and they keep their leads (AC15)", async () => {
    const member = await createTestUser(DOMAIN, "sales");
    const at = new Date().toISOString();
    const { data: lead } = await db
      .from("leads")
      .insert({
        email_normalized: `kept.${randomUUID().slice(0, 8)}@${DOMAIN}`,
        name: "Kept Lead",
        company: "Kept Ltd",
        language: "es",
        owner_id: member.userId,
        consent_at: at,
        consent_version: "v1",
      })
      .select("id")
      .single();

    const result = await setActive(asAdmin, member.userId, false);

    expect(result.data?.message).toBe(
      "Member deactivated. They can no longer sign in.",
    );
    expect((await memberByEmail(member.email))?.active).toBe(false);
    const { data: auth } = await db.auth.admin.getUserById(member.userId);
    expect(Date.parse(auth.user?.banned_until ?? "")).toBeGreaterThan(
      Date.now(),
    );
    const { data: kept } = await db
      .from("leads")
      .select("owner_id")
      .eq("id", lead?.id as string)
      .single();
    expect(kept?.owner_id).toBe(member.userId);
    await expect(signedInClient(member.email)).rejects.toThrow();
  });

  it("reactivates a member and lifts the ban", async () => {
    const member = await createTestUser(DOMAIN, "sales");
    await setActive(asAdmin, member.userId, false);

    const result = await setActive(asAdmin, member.userId, true);

    expect(result.data?.message).toBe("Member reactivated.");
    expect((await memberByEmail(member.email))?.active).toBe(true);
    const { data: auth } = await db.auth.admin.getUserById(member.userId);
    const bannedUntil = auth.user?.banned_until;
    expect(!bannedUntil || Date.parse(bannedUntil) <= Date.now()).toBe(true);
    await expect(signedInClient(member.email)).resolves.toBeTruthy();
  });

  it("refuses a sales member, and bans nobody", async () => {
    const member = await createTestUser(DOMAIN, "sales");

    expect((await setActive(asSales, member.userId, false)).error?.code).toBe(
      "FORBIDDEN",
    );
    expect((await memberByEmail(member.email))?.active).toBe(true);
    const { data: auth } = await db.auth.admin.getUserById(member.userId);
    expect(auth.user?.banned_until ?? null).toBeNull();
  });
});

describe("setActive, the hard cases", () => {
  it("refuses to deactivate the last active admin, and blocks nobody's sign-in (AC27, L264)", async () => {
    const keeper = await memberByEmail(KEEPER_ADMIN_EMAIL);
    if (!keeper) throw new Error("test setup failed: no keeper admin");
    expect((await changeRole(asAdmin, keeper.user_id, "sales")).success).toBe(
      true,
    );
    try {
      await expectOnlyActiveAdmin(admin.email);
      const result = await setActive(asAdmin, admin.userId, false);
      expect(result.error).toEqual({
        code: "LAST_ADMIN",
        message: "The CRM needs at least one active admin.",
      });
      expect((await memberByEmail(admin.email))?.active).toBe(true);
      const { data: auth } = await db.auth.admin.getUserById(admin.userId);
      expect(auth.user?.banned_until ?? null).toBeNull();
    } finally {
      await changeRole(asAdmin, keeper.user_id, "admin");
    }
  });

  it("answers “no longer exists” for an unknown member", async () => {
    expect((await setActive(asAdmin, randomUUID(), false)).error).toEqual({
      code: "NOT_FOUND",
      message: "That member no longer exists.",
    });
  });

  it("undoes a reactivation whose sign-in unblock failed, so it can simply be tried again (L265)", async () => {
    const member = await createTestUser(DOMAIN, "sales");
    await setActive(asAdmin, member.userId, false);
    const spy = failRequests(
      `/auth/v1/admin/users/${member.userId}`,
      { code: "unexpected_failure" },
      "PUT",
    );
    try {
      const result = await setActive(asAdmin, member.userId, true);
      expect(result.error?.code).toBe("UNAVAILABLE");
    } finally {
      spy.mockRestore();
    }
    // Still shown (and treated) as deactivated: the Reactivate button is there to try again.
    expect((await memberByEmail(member.email))?.active).toBe(false);
    expect((await setActive(asAdmin, member.userId, true)).success).toBe(true);
  });

  it("keeps a deactivation whose sign-in block failed: the CRM already refuses them (L265)", async () => {
    const member = await createTestUser(DOMAIN, "sales");
    outcomes.length = 0;
    const spy = failRequests(
      `/auth/v1/admin/users/${member.userId}`,
      { code: "unexpected_failure" },
      "PUT",
    );
    try {
      const result = await setActive(asAdmin, member.userId, false);
      expect(result.data?.message).toBe(
        "Member deactivated. They can no longer sign in.",
      );
    } finally {
      spy.mockRestore();
    }
    expect((await memberByEmail(member.email))?.active).toBe(false);
    expect(outcomes).toContain("MEMBER_BAN_FAILED");
  });
});

describe("invite, the remaining cases (L266)", () => {
  it("says the role stays as it was when re-inviting with another role", async () => {
    const email = newEmail();
    await inviteMember(asAdmin, email, "sales");
    await linkSentTo(email, 1);
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    const again = await inviteMember(asAdmin, email, "admin");

    expect(again.data?.message).toBe(
      `Invitation sent again to ${email}. Their role stays Sales; change it in the list.`,
    );
    expect((await memberByEmail(email))?.role).toBe("sales");
  });

  it("answers “already a member” when a simultaneous invite wrote the member first", async () => {
    const email = newEmail();
    const spy = failRequests(
      "/rest/v1/members",
      { code: "23505", message: "duplicate key" },
      "POST",
    );
    try {
      expect((await inviteMember(asAdmin, email, "sales")).error?.code).toBe(
        "ALREADY_MEMBER",
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe("listTeam", () => {
  it("shows each member's email, role and whether they are active, invited or deactivated", async () => {
    const invited = newEmail();
    await inviteMember(asAdmin, invited, "sales");
    const gone = await createTestUser(DOMAIN, "sales");
    await setActive(asAdmin, gone.userId, false);

    const team = await listTeam(asAdmin);
    const ours = (email: string) =>
      team.find((member) => member.email === email);

    expect(ours(sales.email)).toMatchObject({
      id: sales.userId,
      role: "sales",
      status: "active",
    });
    expect(ours(admin.email)).toMatchObject({
      role: "admin",
      status: "active",
    });
    expect(ours(invited)).toMatchObject({ role: "sales", status: "invited" });
    expect(ours(gone.email)).toMatchObject({ status: "deactivated" });
  });

  it("refuses anyone but an active admin, before touching the secret key", async () => {
    await expect(listTeam(asSales)).rejects.toThrow("FORBIDDEN");
  });
});

describe("the form actions", () => {
  beforeEach(() => {
    jar.clear();
    navigation.redirectedTo = "";
    revalidated.length = 0;
  });

  async function signInAs(user: TestUser) {
    for (const [name, value] of await signedInCookies(user.email)) {
      jar.set(name, value);
    }
  }

  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  }

  it("invite as the signed-in admin and redraw the members page", async () => {
    await signInAs(admin);
    const email = newEmail();
    const { inviteMemberAction } = await import("./actions");

    const result = await inviteMemberAction(
      null,
      form({ email, role: "sales" }),
    );

    expect(result.success).toBe(true);
    expect(await memberByEmail(email)).not.toBeNull();
    expect(revalidated).toEqual(["/members"]);
  });

  it("change a role and deactivate through the form fields", async () => {
    await signInAs(admin);
    const member = await createTestUser(DOMAIN, "sales");
    const { changeRoleAction, setActiveAction } = await import("./actions");

    await changeRoleAction(
      null,
      form({ memberId: member.userId, role: "admin" }),
    );
    await setActiveAction(
      null,
      form({ memberId: member.userId, active: "false" }),
    );

    expect(await memberByEmail(member.email)).toMatchObject({
      role: "admin",
      active: false,
    });
  });

  it("refuse a sales member's role change and deactivation at the form too", async () => {
    await signInAs(sales);
    const member = await createTestUser(DOMAIN, "sales");
    const { changeRoleAction, setActiveAction } = await import("./actions");

    expect(
      (
        await changeRoleAction(
          null,
          form({ memberId: member.userId, role: "admin" }),
        )
      ).error?.code,
    ).toBe("FORBIDDEN");
    expect(
      (
        await setActiveAction(
          null,
          form({ memberId: member.userId, active: "false" }),
        )
      ).error?.code,
    ).toBe("FORBIDDEN");
    expect(await memberByEmail(member.email)).toMatchObject({
      role: "sales",
      active: true,
    });
  });

  it("refuse an active value other than true or false, changing nothing", async () => {
    await signInAs(admin);
    const member = await createTestUser(DOMAIN, "sales");
    const { setActiveAction } = await import("./actions");

    const result = await setActiveAction(
      null,
      form({ memberId: member.userId, active: "maybe" }),
    );

    expect(result.error?.code).toBe("INVALID");
    expect((await memberByEmail(member.email))?.active).toBe(true);
  });

  it("refuse a sales member at the form too", async () => {
    await signInAs(sales);
    const { inviteMemberAction } = await import("./actions");

    const result = await inviteMemberAction(
      null,
      form({ email: newEmail(), role: "admin" }),
    );

    expect(result.error?.code).toBe("FORBIDDEN");
  });

  it("send a request without a session to sign in", async () => {
    const { inviteMemberAction } = await import("./actions");

    await expect(
      inviteMemberAction(null, form({ email: newEmail(), role: "admin" })),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(navigation.redirectedTo).toBe("/login");
  });
});
