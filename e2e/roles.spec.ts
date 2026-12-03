import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  createTestUser,
  removeTestData,
  signedInClient,
  type TestUser,
} from "../tests/support/auth";
import { testAdminClient } from "../tests/support/local-supabase";
import { postEnquiry, signIn, signInLinkFor } from "./support/app";

// T026 — sign-in and role access, end to end (AC7, AC8, AC11, AC12, AC13): signed out, every CRM
// page sends you to sign in; a member signs in with the emailed link; sales sees every lead but
// cannot change another member's lead — neither on screen nor by calling the database directly;
// an admin reassigns a lead and changes its status.

const DOMAIN = "t026-roles.example.com";
const MARKER = `rol${randomUUID().slice(0, 8)}`;
let admin: TestUser;
let sales: TestUser;
let colleague: TestUser;
const lead = { others: "", open: "" };

async function leadIdFor(email: string): Promise<string> {
  const { data, error } = await testAdminClient()
    .from("leads")
    .select("id")
    .eq("email_normalized", email)
    .single();
  if (error) throw new Error(`test read failed: ${error.code}`);
  return data.id as string;
}

async function leadRow(id: string) {
  const { data, error } = await testAdminClient()
    .from("leads")
    .select("status, owner_id")
    .eq("id", id)
    .single();
  if (error) throw new Error(`test read failed: ${error.code}`);
  return data;
}

test.beforeAll(async ({ request }) => {
  admin = await createTestUser(DOMAIN, "admin");
  sales = await createTestUser(DOMAIN, "sales");
  colleague = await createTestUser(DOMAIN, "sales");
  for (const [key, name] of [
    ["others", "Owned Elsewhere"],
    ["open", "Open Lead"],
  ] as const) {
    const email = `${key}.${MARKER}@${DOMAIN}`;
    expect(
      await postEnquiry(request, {
        name: `${name} ${MARKER}`,
        company: `${MARKER} Ltd`,
        email,
        challenge: "Need a CRM.",
      }),
    ).toBe(201);
    lead[key] = await leadIdFor(email);
  }
  // The colleague already works this one.
  const { error } = await testAdminClient()
    .from("leads")
    .update({ owner_id: colleague.userId, status: "contacted" })
    .eq("id", lead.others);
  if (error) throw new Error(`test setup failed: ${error.code}`);
});

test.afterAll(async () => {
  await removeTestData(DOMAIN);
});

test("signed out, every CRM page sends you to sign in and shows nothing", async ({
  page,
}) => {
  for (const path of ["/leads", `/leads/${lead.open}`, "/members", "/alerts"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText(MARKER)).toHaveCount(0);
  }
});

test("a member signs in with the emailed link and lands in the CRM", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(sales.email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText(/link/i);

  // The emailed link carries a one-time token; opening it on the CRM signs the person in.
  const link = new URL(await signInLinkFor(sales.email));
  const token = link.searchParams.get("token_hash");
  expect(token).toBeTruthy();
  await page.goto(`/auth/confirm?token_hash=${token}&type=email`);
  // The link is only spent when the person presses Sign in (mail scanners only GET it — T016).
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/leads$/);
  await expect(page.getByText(`${sales.email} · Sales`)).toBeVisible();
});

test("sales sees every lead, including one another member owns", async ({
  page,
}) => {
  await signIn(page.context(), sales.email);
  await page.goto(`/leads?q=${MARKER}`);

  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(
    page.getByRole("link", { name: `Owned Elsewhere ${MARKER}` }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: `Open Lead ${MARKER}` }),
  ).toBeVisible();
});

test("sales cannot change another member's lead: not on screen, not by calling the database", async ({
  page,
}) => {
  await signIn(page.context(), sales.email);
  await page.goto(`/leads/${lead.others}`);

  await expect(
    page.getByText("Only the owner or an admin can change this lead."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save status" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Claim this lead" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Assign" })).toHaveCount(0);

  // Straight to the database as that member, skipping the screen entirely.
  const asSales = await signedInClient(sales.email);
  const status = await asSales.rpc("set_lead_status", {
    p_lead: lead.others,
    p_status: "qualified",
  });
  const assign = await asSales.rpc("assign_lead", {
    p_lead: lead.others,
    p_member: sales.userId,
  });
  expect([status.error?.code, status.error?.message]).toEqual([
    "P0001",
    "FORBIDDEN",
  ]);
  expect([assign.error?.code, assign.error?.message]).toEqual([
    "P0001",
    "FORBIDDEN",
  ]);
  expect(await leadRow(lead.others)).toEqual({
    status: "contacted",
    owner_id: colleague.userId,
  });
});

test("an admin reassigns a lead and changes its status", async ({ page }) => {
  await signIn(page.context(), admin.email);
  await page.goto(`/leads/${lead.open}`);

  await page.getByLabel("Owner").selectOption({ label: sales.email });
  await page.getByRole("button", { name: "Assign" }).click();
  await expect(page.getByText("Owner changed.")).toBeVisible();

  await page.getByLabel("Status").selectOption({ label: "Qualified" });
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByText("Status changed to Qualified.")).toBeVisible();

  expect(await leadRow(lead.open)).toEqual({
    status: "qualified",
    owner_id: sales.userId,
  });
});
