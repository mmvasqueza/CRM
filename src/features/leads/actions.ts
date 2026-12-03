"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireMember } from "@/features/auth/session";
import {
  assignLead,
  claimLead,
  deleteLead,
  setLeadStatus,
  type ActionResult,
} from "./lead-actions";

// T021 — the lead actions as form actions (useActionState). Server Actions are public endpoints:
// each one checks the member on the server, reads only the fields it needs, and leaves every
// permission to the database functions behind lead-actions.ts.

type State = ActionResult | null;

/** A form field as text; anything else (a file, nothing) reads as "". */
function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

// After every action, refused ones included: a refusal such as "already taken" proves the page
// is out of date, so it is redrawn and stops offering what is no longer possible (review L260).
function refresh(leadId: string): void {
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
}

// A request without an owner field is not a choice of "Unassigned" (an empty value is): it is
// answered as not valid, never read as unassign (review L258). Not a uuid, so assignLead refuses it.
const OWNER_MISSING = "missing";

export async function claimLeadAction(
  _previous: State,
  formData: FormData,
): Promise<ActionResult> {
  const { supabase } = await requireMember();
  const leadId = field(formData, "leadId");
  const result = await claimLead(supabase, leadId);
  refresh(leadId);
  return result;
}

export async function setStatusAction(
  _previous: State,
  formData: FormData,
): Promise<ActionResult> {
  const { supabase } = await requireMember();
  const leadId = field(formData, "leadId");
  const result = await setLeadStatus(
    supabase,
    leadId,
    field(formData, "status"),
  );
  refresh(leadId);
  return result;
}

export async function assignLeadAction(
  _previous: State,
  formData: FormData,
): Promise<ActionResult> {
  const { supabase } = await requireMember();
  const leadId = field(formData, "leadId");
  const raw = formData.get("ownerId");
  const ownerId = typeof raw === "string" ? raw || null : OWNER_MISSING;
  const result = await assignLead(supabase, leadId, ownerId);
  refresh(leadId);
  return result;
}

export async function deleteLeadAction(
  _previous: State,
  formData: FormData,
): Promise<ActionResult> {
  const { supabase } = await requireMember();
  const leadId = field(formData, "leadId");
  const result = await deleteLead(
    supabase,
    leadId,
    field(formData, "confirm") === "yes",
  );
  if (!result.success) return result;
  revalidatePath("/leads");
  redirect("/leads");
}
