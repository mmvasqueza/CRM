import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  createTestUser,
  removeTestData,
  type TestUser,
} from "../tests/support/auth";
import { testAdminClient } from "../tests/support/local-supabase";
import { postEnquiry, signIn } from "./support/app";

// T025 — lead capture and alert, end to end (AC1, AC21): the website posts its contact form, the
// CRM answers 201, the lead is at the top of the list as New and Unassigned with every field and
// the consent, and every active member's new-lead alert is sent. The alert email's content (link,
// no email/phone/challenge) is proven by the template's unit test (T013), which the sender uses:
// the capture mailbox lives inside the app server, out of a browser's reach (no test-only door).

const DOMAIN = "t025-capture.example.com";
const MARKER = `cap${randomUUID().slice(0, 8)}`;
let admin: TestUser;
let sales: TestUser;

test.beforeAll(async () => {
  admin = await createTestUser(DOMAIN, "admin");
  sales = await createTestUser(DOMAIN, "sales");
});

test.afterAll(async () => {
  await removeTestData(DOMAIN);
});

test("a website enquiry becomes a New, unassigned lead at the top of the list", async ({
  page,
  request,
}) => {
  // An earlier lead first, so "newest at the top" is really tested (review: with one lead, any
  // order put it first).
  const earlier = `Earlier Lead ${MARKER}`;
  expect(
    await postEnquiry(request, {
      name: earlier,
      company: `${MARKER} Older Ltd`,
      email: `earlier.${MARKER}@${DOMAIN}`,
      challenge: "Asked first.",
    }),
  ).toBe(201);

  const name = `Carmen Duarte ${MARKER}`;
  const status = await postEnquiry(request, {
    name,
    company: "Panadería Duarte",
    email: `carmen.${MARKER}@${DOMAIN}`,
    phone: "+505 8222 3333",
    companySize: "pequena",
    service: "web",
    challenge: "Vender pan en línea.",
  });
  expect(status).toBe(201);

  await signIn(page.context(), sales.email);
  await page.goto(`/leads?q=${MARKER}`);

  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText(earlier);
  const first = rows.first();
  await expect(first).toContainText(name);
  await expect(first).toContainText("Panadería Duarte");
  await expect(first).toContainText("New");
  await expect(first).toContainText("Unassigned");

  await first.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const contact = page.locator("dl").first();
  await expect(contact).toContainText(`carmen.${MARKER}@${DOMAIN}`);
  await expect(contact).toContainText("+505 8222 3333");
  // Every field the form sent, as the screen words it (review: size, service and language were
  // not checked, so "Not given" passed).
  await expect(contact).toContainText("Panadería Duarte");
  await expect(contact).toContainText("Small");
  await expect(contact).toContainText("Website");
  await expect(contact).toContainText("Spanish");
  await expect(contact).toContainText("wording version v1");
  await expect(page.getByText("Vender pan en línea.")).toBeVisible();
});

test("every active member is alerted about the new lead, and the alert is sent", async ({
  request,
}) => {
  const email = `grace.${MARKER}@${DOMAIN}`;
  expect(
    await postEnquiry(request, {
      name: `Grace Miller ${MARKER}`,
      company: "Miller Logistics",
      email,
      challenge: "Two systems by hand.",
      language: "en",
    }),
  ).toBe(201);
  const db = testAdminClient();
  const lead = await db
    .from("leads")
    .select("id")
    .eq("email_normalized", email)
    .single();
  if (lead.error) throw new Error(`test read failed: ${lead.error.code}`);
  const active = await db.from("members").select("user_id").eq("active", true);
  if (active.error) throw new Error(`test read failed: ${active.error.code}`);

  // The CRM sends right after answering the website (no waiting for the 2-minute retry job).
  await expect
    .poll(
      async () => {
        const jobs = await db
          .from("alert_jobs")
          .select("recipient_id, kind, status")
          .eq("lead_id", lead.data.id);
        return (jobs.data ?? [])
          .map((job) => `${job.recipient_id} ${job.kind} ${job.status}`)
          .sort();
      },
      { timeout: 20_000 },
    )
    .toEqual(
      (active.data ?? [])
        .map((member) => `${member.user_id} new_lead sent`)
        .sort(),
    );
  expect((active.data ?? []).map((member) => member.user_id)).toEqual(
    expect.arrayContaining([admin.userId, sales.userId]),
  );
});
