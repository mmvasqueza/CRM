import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { log } from "@/lib/log";
import { STATUS_LABELS } from "./display";
import { LEAD_STATUSES } from "./queries";

// T021 — what a member can do to a lead: claim it, change its status, assign it, delete it
// (AC10, AC11, AC13, AC14, AC26). Every call runs AS the member (their session client) through
// the T008 database functions, which decide who may do what; nothing here grants a permission.
// Input is checked first, so a malformed request never reaches the database, and every refusal
// comes back in the plan's words, never as a raw database error.

export const ACTION_MESSAGES = {
  FORBIDDEN: "Only the owner or an admin can change this lead.",
  ALREADY_TAKEN: "This lead was already taken.",
  NOT_FOUND: "This lead no longer exists.",
  INACTIVE_MEMBER: "That member is deactivated.",
  INVALID: "That choice is not valid. Please pick again.",
  OPEN_LEAD_EXISTS:
    "Another open lead has this email, so this one cannot be reopened.",
  CONFIRM_DELETE: "Tick the box to confirm the deletion.",
  UNAVAILABLE: "That did not work. Please try again in a moment.",
} as const;

export type ActionCode = keyof typeof ACTION_MESSAGES;

export type ActionResult =
  | {
      readonly success: true;
      readonly data: { readonly message: string };
      readonly error: null;
    }
  | {
      readonly success: false;
      readonly data: null;
      readonly error: { readonly code: ActionCode; readonly message: string };
    };

// The codes the database functions raise (SQLSTATE P0001, the code as the message).
const DATABASE_CODES = new Set<ActionCode>([
  "FORBIDDEN",
  "ALREADY_TAKEN",
  "NOT_FOUND",
  "INACTIVE_MEMBER",
  "INVALID",
  "OPEN_LEAD_EXISTS",
]);

const isUuid = (value: string): boolean => z.uuid().safeParse(value).success;

function done(message: string): ActionResult {
  return { success: true, data: { message }, error: null };
}

function refused(code: ActionCode): ActionResult {
  return {
    success: false,
    data: null,
    error: { code, message: ACTION_MESSAGES[code] },
  };
}

/** Runs one lead function; answers its refusal in words, or UNAVAILABLE for anything else. */
async function run(
  client: SupabaseClient,
  fn: string,
  args: Record<string, unknown>,
  success: { readonly outcome: string; readonly leadId: string },
): Promise<ActionResult | null> {
  const { error } = await client.rpc(fn, args);
  if (!error) {
    log.info({ outcome: success.outcome, leadId: success.leadId });
    return null;
  }
  const code = error.code === "P0001" ? error.message : "";
  if (DATABASE_CODES.has(code as ActionCode))
    return refused(code as ActionCode);
  log.error({ outcome: "LEAD_ACTION_FAILED", code: error.code });
  return refused("UNAVAILABLE");
}

export async function claimLead(
  client: SupabaseClient,
  leadId: string,
): Promise<ActionResult> {
  if (!isUuid(leadId)) return refused("NOT_FOUND");
  const failure = await run(
    client,
    "claim_lead",
    { p_lead: leadId },
    { outcome: "LEAD_CLAIMED", leadId },
  );
  return failure ?? done("You now own this lead.");
}

export async function setLeadStatus(
  client: SupabaseClient,
  leadId: string,
  status: string,
): Promise<ActionResult> {
  if (!isUuid(leadId)) return refused("NOT_FOUND");
  const known = LEAD_STATUSES.find((value) => value === status);
  if (!known) return refused("INVALID");
  const failure = await run(
    client,
    "set_lead_status",
    { p_lead: leadId, p_status: known },
    { outcome: "LEAD_STATUS_CHANGED", leadId },
  );
  return failure ?? done(`Status changed to ${STATUS_LABELS[known]}.`);
}

/** memberId null unassigns the lead. */
export async function assignLead(
  client: SupabaseClient,
  leadId: string,
  memberId: string | null,
): Promise<ActionResult> {
  if (!isUuid(leadId)) return refused("NOT_FOUND");
  if (memberId !== null && !isUuid(memberId)) return refused("INVALID");
  const failure = await run(
    client,
    "assign_lead",
    { p_lead: leadId, p_member: memberId },
    { outcome: "LEAD_ASSIGNED", leadId },
  );
  return (
    failure ?? done(memberId ? "Owner changed." : "The lead is now unassigned.")
  );
}

/** Permanent (privacy requests): nothing happens until the deletion is confirmed. */
export async function deleteLead(
  client: SupabaseClient,
  leadId: string,
  confirmed: boolean,
): Promise<ActionResult> {
  if (!isUuid(leadId)) return refused("NOT_FOUND");
  if (!confirmed) return refused("CONFIRM_DELETE");
  const failure = await run(
    client,
    "delete_lead",
    { p_lead: leadId },
    { outcome: "LEAD_DELETED", leadId },
  );
  return failure ?? done("Lead deleted.");
}
