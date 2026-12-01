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
  removeTestData,
  signedInClient,
  signedInCookies,
  type TestUser,
} from "../../../tests/support/auth";
import {
  appEnvForLocalSupabase,
  testAdminClient,
} from "../../../tests/support/local-supabase";
import {
  ACTION_MESSAGES,
  assignLead,
  claimLead,
  deleteLead,
  setLeadStatus,
} from "./lead-actions";
import { listLeads } from "./queries";

// T021 — the lead actions against the real local Supabase. The database functions (T008) decide
// who may do what; these tests prove the CRM calls them AS the signed-in member and turns every
// refusal into the plan's words (AC10, AC11, AC13, AC14, AC26).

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

const DOMAIN = "t021.example.com";
const db = testAdminClient();

let admin: TestUser;
let sales: TestUser;
let otherSales: TestUser;
let inactive: TestUser;
let asAdmin: SupabaseClient;
let asSales: SupabaseClient;
let asOtherSales: SupabaseClient;

async function newLead(
  fields: { owner?: string | null; status?: string; email?: string } = {},
) {
  const at = new Date().toISOString();
  const { data, error } = await db
    .from("leads")
    .insert({
      email_normalized:
        fields.email ?? `lead.${randomUUID().slice(0, 8)}@${DOMAIN}`,
      name: "Action Test",
      company: "Actions Ltd",
      language: "es",
      status: fields.status ?? "new",
      owner_id: fields.owner ?? null,
      consent_at: at,
      consent_version: "v1",
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`test setup failed: ${error?.code}`);
  return data.id as string;
}

async function leadRow(id: string) {
  const { data } = await db
    .from("leads")
    .select("owner_id, status")
    .eq("id", id)
    .maybeSingle();
  return data as { owner_id: string | null; status: string } | null;
}

beforeAll(async () => {
  admin = await createTestUser(DOMAIN, "admin");
  sales = await createTestUser(DOMAIN, "sales");
  otherSales = await createTestUser(DOMAIN, "sales");
  inactive = await createTestUser(DOMAIN, "inactive");
  asAdmin = await signedInClient(admin.email);
  asSales = await signedInClient(sales.email);
  asOtherSales = await signedInClient(otherSales.email);
}, 60_000);

beforeEach(() => {
  outcomes.length = 0;
});

afterAll(async () => {
  await removeTestData(DOMAIN);
});

describe("the plan's messages", () => {
  it("are exactly the words the plan and the sketch promise", () => {
    expect(ACTION_MESSAGES).toMatchObject({
      FORBIDDEN: "Only the owner or an admin can change this lead.",
      ALREADY_TAKEN: "This lead was already taken.",
      NOT_FOUND: "This lead no longer exists.",
      INACTIVE_MEMBER: "That member is deactivated.",
    });
  });
});

describe("claimLead", () => {
  it("makes a sales member the owner of an unassigned lead (AC10)", async () => {
    const id = await newLead();

    const result = await claimLead(asSales, id);

    expect(result).toEqual({
      success: true,
      data: { message: "You now own this lead." },
      error: null,
    });
    expect((await leadRow(id))?.owner_id).toBe(sales.userId);
    expect(outcomes).toContain("LEAD_CLAIMED");
  });

  it("tells the second claimer the lead was already taken", async () => {
    const id = await newLead({ owner: otherSales.userId });

    const result = await claimLead(asSales, id);

    expect(result).toEqual({
      success: false,
      data: null,
      error: { code: "ALREADY_TAKEN", message: "This lead was already taken." },
    });
    expect((await leadRow(id))?.owner_id).toBe(otherSales.userId);
  });

  it("lets exactly one of two simultaneous claims win (AC26)", async () => {
    const id = await newLead();

    const results = await Promise.all([
      claimLead(asSales, id),
      claimLead(asOtherSales, id),
    ]);

    expect(results.filter((result) => result.success)).toHaveLength(1);
    expect(
      results.filter((result) => result.error?.code === "ALREADY_TAKEN"),
    ).toHaveLength(1);
    const winner = results[0]?.success ? sales.userId : otherSales.userId;
    expect((await leadRow(id))?.owner_id).toBe(winner);
  });

  it.each(["not-a-uuid", ""])(
    "answers “no longer exists” for a malformed id (%j) without asking the database",
    async (id) => {
      const spy = vi.spyOn(globalThis, "fetch");
      try {
        const result = await claimLead(asSales, id);
        expect(result.error?.code).toBe("NOT_FOUND");
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it("answers “no longer exists” for a lead that is gone", async () => {
    const result = await claimLead(asSales, randomUUID());

    expect(result.error).toEqual({
      code: "NOT_FOUND",
      message: "This lead no longer exists.",
    });
  });
});

describe("setLeadStatus", () => {
  it("lets the owner change the status of their lead", async () => {
    const id = await newLead({ owner: sales.userId });

    const result = await setLeadStatus(asSales, id, "contacted");

    expect(result.data?.message).toBe("Status changed to Contacted.");
    expect((await leadRow(id))?.status).toBe("contacted");
    expect(outcomes).toContain("LEAD_STATUS_CHANGED");
  });

  it("refuses a sales member on someone else's lead, and leaves it unchanged (AC11)", async () => {
    const id = await newLead({ owner: otherSales.userId });

    const result = await setLeadStatus(asSales, id, "qualified");

    expect(result.error).toEqual({
      code: "FORBIDDEN",
      message: "Only the owner or an admin can change this lead.",
    });
    expect(await leadRow(id)).toEqual({
      owner_id: otherSales.userId,
      status: "new",
    });
  });

  it("lets an admin change the status of any lead (AC13)", async () => {
    const id = await newLead({ owner: otherSales.userId });

    const result = await setLeadStatus(asAdmin, id, "disqualified");

    expect(result.success).toBe(true);
    expect((await leadRow(id))?.status).toBe("disqualified");
  });

  it.each(["won", "", "NEW"])(
    "refuses an unknown status (%j) without asking the database",
    async (status) => {
      const id = await newLead({ owner: sales.userId });
      const spy = vi.spyOn(globalThis, "fetch");
      try {
        const result = await setLeadStatus(asSales, id, status);
        expect(result.error).toEqual({
          code: "INVALID",
          message: "That choice is not valid. Please pick again.",
        });
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it("explains why a disqualified lead cannot be reopened while another open lead has its email", async () => {
    const email = `twin.${randomUUID().slice(0, 8)}@${DOMAIN}`;
    const closed = await newLead({
      owner: sales.userId,
      status: "disqualified",
      email,
    });
    await newLead({ email });

    const result = await setLeadStatus(asSales, closed, "new");

    expect(result.error).toEqual({
      code: "OPEN_LEAD_EXISTS",
      message:
        "Another open lead has this email, so this one cannot be reopened.",
    });
  });
});

describe("assignLead", () => {
  it("lets an admin give a lead to an active member, and take it back (AC13)", async () => {
    const id = await newLead();

    const given = await assignLead(asAdmin, id, sales.userId);
    expect(given.data?.message).toBe("Owner changed.");
    expect((await leadRow(id))?.owner_id).toBe(sales.userId);
    expect(outcomes).toContain("LEAD_ASSIGNED");

    const taken = await assignLead(asAdmin, id, null);
    expect(taken.data?.message).toBe("The lead is now unassigned.");
    expect((await leadRow(id))?.owner_id).toBeNull();
  });

  it("refuses a deactivated member as the new owner", async () => {
    const id = await newLead();

    const result = await assignLead(asAdmin, id, inactive.userId);

    expect(result.error).toEqual({
      code: "INACTIVE_MEMBER",
      message: "That member is deactivated.",
    });
    expect((await leadRow(id))?.owner_id).toBeNull();
  });

  it("refuses a sales member, even directly against the data (AC11)", async () => {
    const id = await newLead({ owner: otherSales.userId });

    const result = await assignLead(asSales, id, sales.userId);

    expect(result.error?.code).toBe("FORBIDDEN");
    expect((await leadRow(id))?.owner_id).toBe(otherSales.userId);
  });

  it("refuses a malformed member id without asking the database", async () => {
    const id = await newLead();
    const spy = vi.spyOn(globalThis, "fetch");
    try {
      expect((await assignLead(asAdmin, id, "someone")).error?.code).toBe(
        "INVALID",
      );
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("deleteLead", () => {
  it("lets an admin delete a lead for good: gone from the list too (AC14, L259)", async () => {
    const email = `gone.${randomUUID().slice(0, 8)}@${DOMAIN}`;
    const id = await newLead({ email });
    expect(
      (await listLeads(asAdmin, { page: 1, q: email }, admin.userId)).total,
    ).toBe(1);

    const result = await deleteLead(asAdmin, id, true);

    expect(result.data?.message).toBe("Lead deleted.");
    expect(await leadRow(id)).toBeNull();
    expect(
      (await listLeads(asAdmin, { page: 1, q: email }, admin.userId)).total,
    ).toBe(0);
    expect(outcomes).toContain("LEAD_DELETED");
  });

  it("deletes nothing until the deletion is confirmed", async () => {
    const id = await newLead();
    const spy = vi.spyOn(globalThis, "fetch");
    try {
      const result = await deleteLead(asAdmin, id, false);
      expect(result.error).toEqual({
        code: "CONFIRM_DELETE",
        message: "Tick the box to confirm the deletion.",
      });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(await leadRow(id)).not.toBeNull();
  });

  it("refuses a sales member (AC11)", async () => {
    const id = await newLead({ owner: sales.userId });

    expect((await deleteLead(asSales, id, true)).error?.code).toBe("FORBIDDEN");
    expect(await leadRow(id)).not.toBeNull();
  });
});

describe("when the database fails for another reason", () => {
  it("says to try again, never a raw error, and logs only the code", async () => {
    const id = await newLead();
    const realFetch = globalThis.fetch;
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        return url.includes("/rest/v1/rpc/claim_lead")
          ? Promise.resolve(
              Response.json(
                // Text that looks like a code, but not raised by a lead function (P0001): never trusted.
                { code: "57P01", message: "FORBIDDEN" },
                { status: 500 },
              ),
            )
          : realFetch(input, init);
      });
    try {
      const result = await claimLead(asSales, id);
      expect(result.error).toEqual({
        code: "UNAVAILABLE",
        message: "That did not work. Please try again in a moment.",
      });
      expect(outcomes).toContain("LEAD_ACTION_FAILED:57P01");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the form actions", () => {
  beforeEach(async () => {
    for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
      vi.stubEnv(name, value);
    }
    jar.clear();
    navigation.redirectedTo = "";
    revalidated.length = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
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

  it("act as the signed-in member and refresh the lead and the list", async () => {
    await signInAs(sales);
    const id = await newLead();
    const { claimLeadAction } = await import("./actions");

    const result = await claimLeadAction(null, form({ leadId: id }));

    expect(result.success).toBe(true);
    expect((await leadRow(id))?.owner_id).toBe(sales.userId);
    expect(revalidated).toEqual([`/leads/${id}`, "/leads"]);
  });

  it("pass the status, the new owner and the confirmation on", async () => {
    await signInAs(admin);
    const id = await newLead();
    const { assignLeadAction, setStatusAction } = await import("./actions");

    expect(
      (await setStatusAction(null, form({ leadId: id, status: "qualified" })))
        .success,
    ).toBe(true);
    expect(revalidated).toEqual([`/leads/${id}`, "/leads"]);
    revalidated.length = 0;
    expect(
      (
        await assignLeadAction(
          null,
          form({ leadId: id, ownerId: sales.userId }),
        )
      ).success,
    ).toBe(true);
    expect(revalidated).toEqual([`/leads/${id}`, "/leads"]);
    expect(await leadRow(id)).toEqual({
      owner_id: sales.userId,
      status: "qualified",
    });
    // An empty owner choice means "Unassigned".
    await assignLeadAction(null, form({ leadId: id, ownerId: "" }));
    expect((await leadRow(id))?.owner_id).toBeNull();
  });

  it("refuse a request with no owner field at all, rather than unassign (L258)", async () => {
    await signInAs(admin);
    const id = await newLead({ owner: sales.userId });
    const { assignLeadAction } = await import("./actions");

    const result = await assignLeadAction(null, form({ leadId: id }));

    expect(result.error?.code).toBe("INVALID");
    expect((await leadRow(id))?.owner_id).toBe(sales.userId);
  });

  it.each([
    ["claim", "ALREADY_TAKEN", {}],
    ["status", "FORBIDDEN", { status: "qualified" }],
    ["assign", "FORBIDDEN", { ownerId: "" }],
  ] as const)(
    "refresh the page after a refused %s too, so it stops offering a stale action (L260, L263)",
    async (action, code, fields) => {
      await signInAs(sales);
      const id = await newLead({ owner: otherSales.userId });
      const actions = await import("./actions");
      const run = {
        claim: actions.claimLeadAction,
        status: actions.setStatusAction,
        assign: actions.assignLeadAction,
      }[action];

      const result = await run(null, form({ leadId: id, ...fields }));

      expect(result.error?.code).toBe(code);
      expect(revalidated).toEqual([`/leads/${id}`, "/leads"]);
    },
  );

  it("take an admin back to the list after a confirmed delete", async () => {
    await signInAs(admin);
    const id = await newLead();
    const { deleteLeadAction } = await import("./actions");

    await expect(
      deleteLeadAction(null, form({ leadId: id, confirm: "yes" })),
    ).rejects.toThrow("NEXT_REDIRECT");

    expect(navigation.redirectedTo).toBe("/leads");
    expect(revalidated).toContain("/leads");
    expect(await leadRow(id)).toBeNull();
  });

  it("keep the lead when the box is not ticked", async () => {
    await signInAs(admin);
    const id = await newLead();
    const { deleteLeadAction } = await import("./actions");

    const result = await deleteLeadAction(null, form({ leadId: id }));

    expect(result.error?.code).toBe("CONFIRM_DELETE");
    expect(navigation.redirectedTo).toBe("");
    expect(await leadRow(id)).not.toBeNull();
  });

  it("send a request without a session to sign in, changing nothing", async () => {
    const id = await newLead();
    const { claimLeadAction } = await import("./actions");

    await expect(claimLeadAction(null, form({ leadId: id }))).rejects.toThrow(
      "NEXT_REDIRECT",
    );
    expect(navigation.redirectedTo).toBe("/login");
    expect((await leadRow(id))?.owner_id).toBeNull();
  });
});
