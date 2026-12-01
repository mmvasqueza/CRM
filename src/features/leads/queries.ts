import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

// T019 — reading the lead list (AC12, AC16, AC20). Every read runs AS the signed-in member (their
// session client), so row-level security decides what comes back: all leads for an active member,
// nothing for anyone else. Newest first, 25 a page, searched and filtered on the server.

export const LEADS_PAGE_SIZE = 25;
const MAX_PAGE = 100_000;
const MAX_SEARCH_LENGTH = 100;

export const LEAD_STATUSES = [
  "new",
  "contacted",
  "qualified",
  "disqualified",
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** A member's id, "unassigned" (no owner) or "me" (the person looking). */
export type OwnerFilter = string;

export interface ListParams {
  readonly page: number;
  readonly q?: string;
  readonly status?: LeadStatus;
  readonly owner?: OwnerFilter;
}

export interface LeadRow {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly company: string;
  readonly receivedAt: string;
  readonly status: LeadStatus;
  readonly ownerId: string | null;
  readonly ownerEmail: string | null;
  readonly enquiries: number;
}

export interface LeadPage {
  readonly rows: readonly LeadRow[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  /** Every member (owners in the rows, choices in the owner filter). */
  readonly members: readonly MemberOption[];
}

export interface MemberOption {
  readonly id: string;
  readonly email: string;
  readonly active: boolean;
}

export class LeadsQueryError extends Error {
  constructor(readonly code: string) {
    super(`leads query failed (${code})`);
    this.name = "LeadsQueryError";
  }
}

type RawParams = Readonly<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/** The address's query, checked: anything unknown or malformed falls back to "no filter". */
export function parseListParams(raw: RawParams): ListParams {
  const pageText = first(raw.page) ?? "";
  const page =
    /^[1-9]\d{0,5}$/.test(pageText) && Number(pageText) <= MAX_PAGE
      ? Number(pageText)
      : 1;
  const q = (first(raw.q) ?? "").trim().slice(0, MAX_SEARCH_LENGTH).trim();
  const status = LEAD_STATUSES.find((known) => known === first(raw.status));
  const ownerText = first(raw.owner) ?? "";
  const owner =
    ownerText === "unassigned" ||
    ownerText === "me" ||
    z.uuid().safeParse(ownerText).success
      ? ownerText
      : undefined;
  return {
    page,
    ...(q ? { q } : {}),
    ...(status ? { status } : {}),
    ...(owner ? { owner } : {}),
  };
}

// A search is matched as the plain text the person typed (review L239, L240): john_doe, Smith &
// Sons and 100% all find themselves. Three layers keep it plain text:
// 1. control characters and * are dropped (PostgREST turns * into a wildcard even inside quotes);
// 2. LIKE's own wildcards % and _, and its escape \, are escaped, so they match only themselves;
// 3. the pattern sits inside one double-quoted PostgREST value, where " and \ are escaped, so
//    commas, parentheses and dots cannot end the value or add a filter.
const SEARCH_DROP = /[\p{C}*]/gu;
const SEARCHED_COLUMNS = ["name", "email_normalized", "company"] as const;

const likeLiteral = (text: string): string => text.replace(/[\\%_]/g, "\\$&");
const quotedValue = (text: string): string =>
  `"${text.replace(/["\\]/g, "\\$&")}"`;

function searchFilter(q: string): string | null {
  const text = q.replace(SEARCH_DROP, "").replace(/\s+/g, " ").trim();
  if (text === "") return null;
  const pattern = quotedValue(`*${likeLiteral(text)}*`);
  return SEARCHED_COLUMNS.map((column) => `${column}.ilike.${pattern}`).join(
    ",",
  );
}

const rowSchema = z.object({
  id: z.string(),
  name: z.string(),
  email_normalized: z.string(),
  company: z.string(),
  status: z.enum(LEAD_STATUSES),
  owner_id: z.string().nullable(),
  created_at: z.string(),
  enquiries: z.array(z.object({ count: z.number() })),
});

const LIST_COLUMNS =
  "id, name, email_normalized, company, status, owner_id, created_at, enquiries(count)";

// PostgREST answers a page past the end with this code instead of an empty page.
const RANGE_NOT_SATISFIABLE = "PGRST103";

function leadsQuery(
  client: SupabaseClient,
  params: ListParams,
  viewerId: string,
  head: boolean,
) {
  let query = client
    .from("leads")
    .select(LIST_COLUMNS, { count: "exact", head });
  const search = params.q ? searchFilter(params.q) : null;
  if (search) query = query.or(search);
  if (params.status) query = query.eq("status", params.status);
  if (params.owner === "unassigned") query = query.is("owner_id", null);
  else if (params.owner) {
    query = query.eq(
      "owner_id",
      params.owner === "me" ? viewerId : params.owner,
    );
  }
  return query;
}

async function countOnly(
  client: SupabaseClient,
  params: ListParams,
  viewerId: string,
): Promise<number> {
  const { count, error } = await leadsQuery(client, params, viewerId, true);
  if (error) throw new LeadsQueryError(error.code);
  return count ?? 0;
}

export async function listLeads(
  client: SupabaseClient,
  params: ListParams,
  viewerId: string,
): Promise<LeadPage> {
  const from = (params.page - 1) * LEADS_PAGE_SIZE;
  const [result, members] = await Promise.all([
    leadsQuery(client, params, viewerId, false)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + LEADS_PAGE_SIZE - 1),
    listMembers(client),
  ]);
  const { data, count, error } = result;
  const pastTheEnd = error?.code === RANGE_NOT_SATISFIABLE;
  if (error && !pastTheEnd) throw new LeadsQueryError(error.code);

  const total = pastTheEnd
    ? await countOnly(client, params, viewerId)
    : (count ?? 0);
  const emails = new Map(members.map((member) => [member.id, member.email]));
  const rows = z
    .array(rowSchema)
    .parse(pastTheEnd ? [] : (data ?? []))
    .map((row): LeadRow => ({
      id: row.id,
      name: row.name,
      email: row.email_normalized,
      company: row.company,
      receivedAt: new Date(row.created_at).toISOString(),
      status: row.status,
      ownerId: row.owner_id,
      ownerEmail: row.owner_id ? (emails.get(row.owner_id) ?? null) : null,
      enquiries: row.enquiries[0]?.count ?? 0,
    }));
  return {
    rows,
    total,
    page: params.page,
    pageCount: Math.max(1, Math.ceil(total / LEADS_PAGE_SIZE)),
    members,
  };
}

/** Every member, active or not, by email: owners in the list and choices in the owner filter. */
export async function listMembers(
  client: SupabaseClient,
): Promise<readonly MemberOption[]> {
  const { data, error } = await client
    .from("members")
    .select("user_id, email, active")
    .order("email");
  if (error) throw new LeadsQueryError(error.code);
  return z
    .array(
      z.object({ user_id: z.string(), email: z.string(), active: z.boolean() }),
    )
    .parse(data ?? [])
    .map((member) => ({
      id: member.user_id,
      email: member.email,
      active: member.active,
    }));
}
