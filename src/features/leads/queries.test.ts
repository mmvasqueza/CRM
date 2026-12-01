// @vitest-environment node
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTestUser,
  removeTestData,
  signedInClient,
  type TestUser,
} from "../../../tests/support/auth";
import {
  localSupabase,
  testAdminClient,
} from "../../../tests/support/local-supabase";
import {
  LEADS_PAGE_SIZE,
  LeadsQueryError,
  listLeads,
  listMembers,
  parseListParams,
} from "./queries";
import { createClient } from "@supabase/supabase-js";

// T019 — the lead list's query, against the real local Supabase and its RLS (AC12, AC16, AC20).
// Every lead here belongs to this suite: its company carries a marker no other suite uses, and
// searches are scoped by it so a developer database with other leads cannot change the counts.

const DOMAIN = "t019.example.com";
const MARKER = `qx${randomUUID().slice(0, 8)}`;
const db = testAdminClient();
const BASE = Date.parse("2026-11-20T12:00:00Z");

let other: TestUser;
let sales: TestUser;
let inactive: TestUser;
let asSales: SupabaseClient;
const ids: string[] = [];

type Status = "new" | "contacted" | "qualified" | "disqualified";

async function insertLead(
  i: number,
  fields: {
    name?: string;
    company?: string;
    status?: Status;
    owner?: string | null;
    enquiries?: number;
    email?: string;
    at?: string;
    /** false: the lead belongs to another group and stays out of `ids` (the main 31). */
    tracked?: boolean;
  } = {},
): Promise<string> {
  const email =
    fields.email ?? `lead-${i}-${randomUUID().slice(0, 6)}@${DOMAIN}`;
  const at = fields.at ?? new Date(BASE - i * 60_000).toISOString();
  const { data, error } = await db
    .from("leads")
    .insert({
      email_normalized: email,
      name: fields.name ?? `Person ${i}`,
      company: fields.company ?? `${MARKER} Company ${i}`,
      language: "es",
      status: fields.status ?? "new",
      owner_id: fields.owner ?? null,
      consent_at: at,
      consent_version: "v1",
      created_at: at,
      last_enquiry_at: at,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`test setup failed: ${error?.code}`);
  for (let n = 0; n < (fields.enquiries ?? 1); n++) {
    const enquiry = await db.from("enquiries").insert({
      lead_id: data.id,
      channel: "website",
      name: fields.name ?? `Person ${i}`,
      company: fields.company ?? `${MARKER} Company ${i}`,
      challenge: "Test challenge",
      language: "es",
      consent_at: at,
      consent_version: "v1",
    });
    if (enquiry.error)
      throw new Error(`test setup failed: ${enquiry.error.code}`);
  }
  if (fields.tracked !== false) ids.push(data.id as string);
  return data.id as string;
}

beforeAll(async () => {
  // A second sales member, not an admin: the CRM never lets its last active admin be removed
  // (AC27), so a test admin on an empty database could never be cleaned up.
  other = await createTestUser(DOMAIN, "sales");
  sales = await createTestUser(DOMAIN, "sales");
  inactive = await createTestUser(DOMAIN, "inactive");
  // 30 leads, newest first by index: 0 is the newest.
  for (let i = 0; i < 30; i++) {
    await insertLead(i, {
      status: i % 4 === 1 ? "contacted" : i % 4 === 2 ? "qualified" : "new",
      owner: i % 3 === 0 ? sales.userId : i % 3 === 1 ? other.userId : null,
    });
  }
  await insertLead(30, {
    name: `Zelda Quintanilla ${MARKER}`,
    company: `Ferretería ${MARKER} El Sol`,
    status: "disqualified",
    enquiries: 2,
    email: `zelda.${MARKER}@${DOMAIN}`,
  });
  asSales = await signedInClient(sales.email);
}, 60_000);

afterAll(async () => {
  await removeTestData(DOMAIN);
});

describe("parseListParams", () => {
  it("defaults to the first page with no filters", () => {
    expect(parseListParams({})).toEqual({ page: 1 });
  });

  it.each(["0", "-1", "abc", "2.5", "", "1e3", "100001"])(
    "reads page %j as the first page",
    (page) => {
      expect(parseListParams({ page }).page).toBe(1);
    },
  );

  it("keeps a valid page, a trimmed search and known filters", () => {
    const owner = randomUUID();
    expect(
      parseListParams({
        page: "3",
        q: "  Rivas ",
        status: "qualified",
        owner,
      }),
    ).toEqual({ page: 3, q: "Rivas", status: "qualified", owner });
  });

  it("accepts the owner words unassigned and me", () => {
    expect(parseListParams({ owner: "unassigned" }).owner).toBe("unassigned");
    expect(parseListParams({ owner: "me" }).owner).toBe("me");
  });

  it("drops an unknown status or owner and an empty search", () => {
    expect(
      parseListParams({ status: "won", owner: "everyone", q: "   " }),
    ).toEqual({ page: 1 });
  });

  it("cuts a search to 100 characters and reads only the first of repeated values", () => {
    const params = parseListParams({
      q: ["a".repeat(150), "b"],
      page: ["2", "9"],
    });
    expect(params.q).toBe("a".repeat(100));
    expect(params.page).toBe(2);
  });
});

describe("listLeads", () => {
  it("shows 25 leads a page, newest first, with the total and a second page", async () => {
    const first = await listLeads(
      asSales,
      { page: 1, q: MARKER },
      sales.userId,
    );
    const second = await listLeads(
      asSales,
      { page: 2, q: MARKER },
      sales.userId,
    );

    expect(LEADS_PAGE_SIZE).toBe(25);
    expect(first.total).toBe(31);
    expect(first.pageCount).toBe(2);
    expect(first.rows).toHaveLength(25);
    expect(first.rows.map((row) => row.id)).toEqual(ids.slice(0, 25));
    expect(second.page).toBe(2);
    expect(second.rows.map((row) => row.id)).toEqual(ids.slice(25));
  });

  it("gives each row what the list shows: name, email, company, received, status, owner and enquiries", async () => {
    const { rows } = await listLeads(
      asSales,
      { page: 1, q: MARKER },
      sales.userId,
    );
    const [newest] = rows;

    expect(newest).toEqual({
      id: ids[0],
      name: "Person 0",
      email: expect.stringMatching(new RegExp(`^lead-0-.+@${DOMAIN}$`)),
      company: `${MARKER} Company 0`,
      receivedAt: new Date(BASE).toISOString(),
      status: "new",
      ownerId: sales.userId,
      ownerEmail: sales.email,
      enquiries: 1,
    });
    expect(rows[2]).toMatchObject({ ownerId: null, ownerEmail: null });
  });

  it("lets a sales member see every lead, including other people's (AC12)", async () => {
    const { rows } = await listLeads(
      asSales,
      { page: 1, q: MARKER },
      sales.userId,
    );

    expect(new Set(rows.map((row) => row.ownerId))).toEqual(
      new Set([sales.userId, other.userId, null]),
    );
  });

  it.each([
    ["part of a name, any case", `zELDa quinTANILLA ${MARKER.toUpperCase()}`],
    ["part of an email", `ZELDA.${MARKER}@`],
    ["part of a company", `ferretería ${MARKER.toUpperCase()}`],
  ])("finds a lead by %s, and only the matches (AC20)", async (_what, q) => {
    const { rows, total } = await listLeads(
      asSales,
      { page: 1, q },
      sales.userId,
    );

    expect(total).toBe(1);
    expect(rows.map((row) => row.name)).toEqual([
      `Zelda Quintanilla ${MARKER}`,
    ]);
    expect(rows[0]?.enquiries).toBe(2);
  });

  it("filters by status (AC20)", async () => {
    const { rows, total } = await listLeads(
      asSales,
      { page: 1, q: MARKER, status: "qualified" },
      sales.userId,
    );

    expect(total).toBe(7);
    expect(rows.every((row) => row.status === "qualified")).toBe(true);
  });

  it("filters by owner: a member, nobody, or the viewer (AC20)", async () => {
    const byOther = await listLeads(
      asSales,
      { page: 1, q: MARKER, owner: other.userId },
      sales.userId,
    );
    const unassigned = await listLeads(
      asSales,
      { page: 1, q: MARKER, owner: "unassigned" },
      sales.userId,
    );
    const mine = await listLeads(
      asSales,
      { page: 1, q: MARKER, owner: "me" },
      sales.userId,
    );

    expect(byOther.total).toBe(10);
    expect(byOther.rows.every((row) => row.ownerId === other.userId)).toBe(
      true,
    );
    expect(unassigned.total).toBe(11);
    expect(unassigned.rows.every((row) => row.ownerId === null)).toBe(true);
    expect(mine.total).toBe(10);
    expect(mine.rows.every((row) => row.ownerId === sales.userId)).toBe(true);
  });

  it("combines a search with a filter", async () => {
    const { total } = await listLeads(
      asSales,
      { page: 1, q: "zelda", status: "new" },
      sales.userId,
    );

    expect(total).toBe(0);
  });

  it.each([
    `x",status.eq.new,name.ilike."*`,
    `${MARKER}),or(status.eq.new`,
    "x*,company.ilike.*",
  ])("treats %j as plain text, never as part of the query", async (q) => {
    const { total } = await listLeads(asSales, { page: 1, q }, sales.userId);

    expect(total).toBe(0);
  });

  describe("search text is taken literally (L239, L240)", () => {
    // Each case has a decoy that a wildcard or a dropped character would also match.
    const LIT = `lt${randomUUID().slice(0, 8)}`;
    const AT = new Date(BASE - 90 * 60_000).toISOString();
    const leadIds = new Map<string, string>();

    beforeAll(async () => {
      const companies = [
        ["underscore", `${LIT} Acme_Uno`],
        ["underscore decoy", `${LIT} AcmeXUno`],
        ["percent", `${LIT} 100% Natural`],
        ["percent decoy", `${LIT} 100X Natural`],
        ["ampersand", `${LIT} Smith & Sons`],
        ["ampersand decoy", `${LIT} Smith Sons`],
        ["quote and backslash", `${LIT} O"Brien \\ Co`],
      ] as const;
      for (const [key, company] of companies) {
        leadIds.set(
          key,
          await insertLead(900, { company, at: AT, tracked: false }),
        );
      }
      leadIds.set(
        "email underscore",
        await insertLead(900, {
          email: `john_doe.${LIT}@${DOMAIN}`,
          company: `${LIT} Email One`,
          at: AT,
          tracked: false,
        }),
      );
      leadIds.set(
        "email underscore decoy",
        await insertLead(900, {
          email: `johnxdoe.${LIT}@${DOMAIN}`,
          company: `${LIT} Email Two`,
          at: AT,
          tracked: false,
        }),
      );
    }, 60_000);

    it.each([
      ["an underscore in a company", () => `${LIT} acme_uno`, "underscore"],
      ["a percent sign", () => `${LIT} 100% natural`, "percent"],
      ["an ampersand", () => `${LIT} smith & sons`, "ampersand"],
      [
        "a double quote and a backslash",
        () => `${LIT} o"brien \\ co`,
        "quote and backslash",
      ],
      [
        "an underscore in an email",
        () => `john_doe.${LIT}`,
        "email underscore",
      ],
    ])("finds %s exactly, and not its decoy", async (_what, query, key) => {
      const { rows, total } = await listLeads(
        asSales,
        { page: 1, q: query() },
        sales.userId,
      );

      expect(rows.map((row) => row.id)).toEqual([leadIds.get(key)]);
      expect(total).toBe(1);
    });

    it("never lets * act as a wildcard (it is dropped)", async () => {
      // With * kept, PostgREST would read it as a wildcard and match "Acme_Uno".
      const { total } = await listLeads(
        asSales,
        { page: 1, q: `${LIT} acme*uno` },
        sales.userId,
      );

      expect(total).toBe(0);
    });
  });

  it("orders leads received at the same moment by id, so no lead repeats or vanishes between pages (L238)", async () => {
    const TIE = `tb${randomUUID().slice(0, 8)}`;
    const at = new Date(BASE - 120 * 60_000).toISOString();
    const tied: string[] = [];
    for (let n = 0; n < LEADS_PAGE_SIZE + 1; n++) {
      tied.push(
        await insertLead(800 + n, {
          company: `${TIE} Tied ${n}`,
          at,
          tracked: false,
          enquiries: 0,
        }),
      );
    }

    const first = await listLeads(asSales, { page: 1, q: TIE }, sales.userId);
    const second = await listLeads(asSales, { page: 2, q: TIE }, sales.userId);

    // Postgres compares uuids byte by byte: the same order as their lower-case hex text.
    const expected = [...tied].sort().reverse();
    expect([...first.rows, ...second.rows].map((row) => row.id)).toEqual(
      expected,
    );
  }, 60_000);

  it("shows an empty page past the last one, with the true total", async () => {
    const result = await listLeads(
      asSales,
      { page: 9, q: MARKER },
      sales.userId,
    );

    expect(result.rows).toEqual([]);
    expect(result.total).toBe(31);
    expect(result.pageCount).toBe(2);
  });

  it("shows a deactivated member nothing (RLS decides, not the query)", async () => {
    const asInactive = await signedInClient(inactive.email);

    const result = await listLeads(
      asInactive,
      { page: 1, q: MARKER },
      inactive.userId,
    );

    expect(result.total).toBe(0);
    expect(result.rows).toEqual([]);
    // An empty list is still one page ("Page 1 of 1"), never "of 0".
    expect(result.pageCount).toBe(1);
  });

  it("throws with the database's code when the query is refused", async () => {
    const { url, publishableKey } = localSupabase();
    const signedOut = createClient(url, publishableKey, {
      auth: { persistSession: false },
    });

    const failure = listLeads(signedOut, { page: 1 }, randomUUID());

    await expect(failure).rejects.toBeInstanceOf(LeadsQueryError);
    await expect(failure).rejects.toMatchObject({ code: "42501" });
  });
});

describe("listMembers", () => {
  it("lists every member (active or not) by email, for the owner filter", async () => {
    const members = await listMembers(asSales);
    const ours = members.filter((member) =>
      member.email.endsWith(`@${DOMAIN}`),
    );

    expect(ours).toEqual(
      expect.arrayContaining([
        { id: other.userId, email: other.email, active: true },
        { id: sales.userId, email: sales.email, active: true },
        { id: inactive.userId, email: inactive.email, active: false },
      ]),
    );
    expect(ours).toHaveLength(3);
  });
});
