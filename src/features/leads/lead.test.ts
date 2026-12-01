// @vitest-environment node
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
import { getLead, LeadsQueryError } from "./queries";

// T020 — reading one lead with its whole enquiry history, against the real local Supabase and its
// RLS (AC1: every submitted field, the language and the consent time; AC6: a repeat enquiry shows
// both messages with their times).

const DOMAIN = "t020.example.com";
const db = testAdminClient();

let owner: TestUser;
let inactive: TestUser;
let asOwner: SupabaseClient;
let leadId: string;

const FIRST = "2026-11-29T23:05:00.000Z";
const REPEAT = "2026-11-30T16:22:00.000Z";

beforeAll(async () => {
  owner = await createTestUser(DOMAIN, "sales");
  inactive = await createTestUser(DOMAIN, "inactive");
  const { data, error } = await db
    .from("leads")
    .insert({
      email_normalized: `grace.${randomUUID().slice(0, 6)}@${DOMAIN}`,
      name: "Grace Johnson",
      company: "Bluefields Tours",
      phone: "+505 5555 0123",
      company_size: "pequena",
      service: "web",
      language: "en",
      status: "contacted",
      owner_id: owner.userId,
      consent_at: FIRST,
      consent_version: "v1",
      created_at: FIRST,
      last_enquiry_at: REPEAT,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`test setup failed: ${error?.code}`);
  leadId = data.id as string;
  const enquiries = await db.from("enquiries").insert([
    {
      lead_id: leadId,
      channel: "website",
      name: "Grace Johnson",
      company: "Bluefields Tours",
      phone: "+505 5555 0123",
      company_size: "pequena",
      service: "web",
      challenge:
        "We take bookings by WhatsApp only.\nWe need a simple website.",
      language: "en",
      consent_at: FIRST,
      consent_version: "v1",
      submitted_at: FIRST,
    },
    {
      lead_id: leadId,
      channel: "website",
      name: "Grace J.",
      company: "Bluefields Tours Ltd",
      phone: null,
      company_size: null,
      service: null,
      challenge: "Following up: we also want online booking.",
      language: "es",
      consent_at: REPEAT,
      consent_version: "v2",
      submitted_at: REPEAT,
    },
  ]);
  if (enquiries.error) {
    throw new Error(`test setup failed: ${enquiries.error.code}`);
  }
  asOwner = await signedInClient(owner.email);
}, 60_000);

afterAll(async () => {
  await removeTestData(DOMAIN);
});

describe("getLead", () => {
  it("returns every field of the lead and its owner (AC1)", async () => {
    const lead = await getLead(asOwner, leadId);

    expect(lead).toMatchObject({
      id: leadId,
      name: "Grace Johnson",
      email: expect.stringMatching(new RegExp(`^grace\\..+@${DOMAIN}$`)),
      company: "Bluefields Tours",
      phone: "+505 5555 0123",
      companySize: "pequena",
      service: "web",
      language: "en",
      status: "contacted",
      ownerId: owner.userId,
      ownerEmail: owner.email,
      receivedAt: FIRST,
      consentAt: FIRST,
      consentVersion: "v1",
    });
  });

  it("returns every enquiry, newest first, with all it sent, its time and its consent (AC6)", async () => {
    const lead = await getLead(asOwner, leadId);

    expect(lead?.enquiries).toEqual([
      {
        id: expect.any(String),
        submittedAt: REPEAT,
        channel: "website",
        name: "Grace J.",
        company: "Bluefields Tours Ltd",
        phone: null,
        companySize: null,
        service: null,
        challenge: "Following up: we also want online booking.",
        language: "es",
        consentAt: REPEAT,
        consentVersion: "v2",
      },
      {
        id: expect.any(String),
        submittedAt: FIRST,
        channel: "website",
        name: "Grace Johnson",
        company: "Bluefields Tours",
        phone: "+505 5555 0123",
        companySize: "pequena",
        service: "web",
        challenge:
          "We take bookings by WhatsApp only.\nWe need a simple website.",
        language: "en",
        consentAt: FIRST,
        consentVersion: "v1",
      },
    ]);
  });

  it.each(["not-a-uuid", "", "1 or 1=1", `${randomUUID()}x`])(
    "answers “no such lead” for a malformed id (%j) without asking the database",
    async (id) => {
      const spy = vi.spyOn(globalThis, "fetch");
      try {
        expect(await getLead(asOwner, id)).toBeNull();
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it("orders enquiries sent at the same moment by id (L251)", async () => {
    const at = "2026-11-28T15:00:00.000Z";
    const { data, error } = await db
      .from("leads")
      .insert({
        email_normalized: `tie.${randomUUID().slice(0, 6)}@${DOMAIN}`,
        name: "Tie Test",
        company: "Same Moment Ltd",
        language: "es",
        consent_at: at,
        consent_version: "v1",
      })
      .select("id")
      .single();
    if (error || !data) throw new Error(`test setup failed: ${error?.code}`);
    // Lower id first: without the tie-break, rows come back in the order they were written.
    const [low, high] = [randomUUID(), randomUUID()].sort() as [string, string];
    for (const id of [low, high]) {
      const inserted = await db.from("enquiries").insert({
        id,
        lead_id: data.id,
        channel: "website",
        name: "Tie Test",
        company: "Same Moment Ltd",
        challenge: "Same moment.",
        language: "es",
        consent_at: at,
        consent_version: "v1",
        submitted_at: at,
      });
      if (inserted.error) {
        throw new Error(`test setup failed: ${inserted.error.code}`);
      }
    }

    const lead = await getLead(asOwner, data.id as string);

    expect(lead?.enquiries.map((enquiry) => enquiry.id)).toEqual([high, low]);
  });

  it("answers “no such lead” for an id that does not exist", async () => {
    expect(await getLead(asOwner, randomUUID())).toBeNull();
  });

  it("shows a deactivated member nothing (RLS decides)", async () => {
    const asInactive = await signedInClient(inactive.email);

    expect(await getLead(asInactive, leadId)).toBeNull();
  });

  it("throws (an error screen), never “no such lead”, when only the lead read fails", async () => {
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
      await expect(getLead(asOwner, leadId)).rejects.toMatchObject({
        code: "57P01",
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("throws with the database's code when the read is refused", async () => {
    const { url, publishableKey } = localSupabase();
    const signedOut = createClient(url, publishableKey, {
      auth: { persistSession: false },
    });

    const failure = getLead(signedOut, leadId);

    await expect(failure).rejects.toBeInstanceOf(LeadsQueryError);
    await expect(failure).rejects.toMatchObject({ code: "42501" });
  });
});
