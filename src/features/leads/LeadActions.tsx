"use client";

import { useActionState, type ReactNode } from "react";
import { STATUS_LABELS } from "./display";
import type { ActionResult } from "./lead-actions";
import { LEAD_STATUSES, type LeadStatus, type MemberOption } from "./queries";

// T021 — the actions panel of the lead detail, as the owner approved it (T018 sketch). It only
// offers what the member's role allows (status for the owner or an admin; claim for an unassigned
// lead; assign and delete for admins); the database functions still decide every request. Each
// form announces its result: a status line on success, an alert on refusal.

type Handler = (
  previous: ActionResult | null,
  formData: FormData,
) => Promise<ActionResult>;

export interface LeadActionHandlers {
  readonly claim: Handler;
  readonly setStatus: Handler;
  readonly assign: Handler;
  readonly remove: Handler;
}

interface LeadActionsProps {
  readonly lead: {
    readonly id: string;
    readonly status: LeadStatus;
    readonly ownerId: string | null;
  };
  readonly viewer: {
    readonly userId: string;
    readonly role: "admin" | "sales";
  };
  readonly members: readonly MemberOption[];
  readonly actions: LeadActionHandlers;
}

const LABEL = "text-sm font-semibold text-slate-700";
const FIELD =
  "min-h-11 min-w-0 max-w-full flex-[1_1_9rem] rounded-lg border border-slate-400 bg-white px-3 text-slate-900";
const PRIMARY =
  "min-h-11 rounded-lg bg-indigo-700 px-4 font-semibold text-white hover:bg-indigo-800 disabled:opacity-60";
const SECONDARY =
  "min-h-11 rounded-lg border border-indigo-700 bg-white px-4 font-semibold text-indigo-800 hover:bg-indigo-50 disabled:opacity-60";

function Result({ state }: { readonly state: ActionResult | null }) {
  if (!state) return null;
  return state.success ? (
    <p role="status" className="text-sm text-emerald-900">
      {state.data.message}
    </p>
  ) : (
    <p role="alert" className="text-sm text-red-800">
      {state.error.message}
    </p>
  );
}

function ActionForm({
  action,
  leadId,
  children,
}: {
  readonly action: Handler;
  readonly leadId: string;
  readonly children: (pending: boolean) => ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="leadId" value={leadId} />
      {children(pending)}
      <Result state={state} />
    </form>
  );
}

function StatusForm({
  lead,
  action,
}: {
  readonly lead: LeadActionsProps["lead"];
  readonly action: Handler;
}) {
  return (
    <ActionForm action={action} leadId={lead.id}>
      {(pending) => (
        <>
          <label htmlFor="lead-status" className={LABEL}>
            Status
          </label>
          <div className="flex flex-wrap gap-2">
            <select
              id="lead-status"
              name="status"
              defaultValue={lead.status}
              className={FIELD}
            >
              {LEAD_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {STATUS_LABELS[status]}
                </option>
              ))}
            </select>
            <button type="submit" disabled={pending} className={PRIMARY}>
              Save status
            </button>
          </div>
        </>
      )}
    </ActionForm>
  );
}

function AssignForm({
  lead,
  members,
  action,
}: {
  readonly lead: LeadActionsProps["lead"];
  readonly members: readonly MemberOption[];
  readonly action: Handler;
}) {
  return (
    <ActionForm action={action} leadId={lead.id}>
      {(pending) => (
        <>
          <label htmlFor="lead-owner" className={LABEL}>
            Owner
          </label>
          <div className="flex flex-wrap gap-2">
            <select
              id="lead-owner"
              name="ownerId"
              defaultValue={lead.ownerId ?? ""}
              className={FIELD}
            >
              <option value="">Unassigned</option>
              {/* Active members, plus the current owner even when deactivated (they keep their
                  leads), so the select never falls back to "Unassigned" and an Assign press never
                  unassigns by accident (review L257). A normal option, not a disabled one: a
                  disabled option is left out of the form, which would unassign the same way.
                  Choosing that owner again is refused by the database: "That member is
                  deactivated." */}
              {members
                .filter((member) => member.active || member.id === lead.ownerId)
                .map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.active
                      ? member.email
                      : `${member.email} (deactivated)`}
                  </option>
                ))}
            </select>
            <button type="submit" disabled={pending} className={SECONDARY}>
              Assign
            </button>
          </div>
        </>
      )}
    </ActionForm>
  );
}

function DeleteForm({
  leadId,
  action,
}: {
  readonly leadId: string;
  readonly action: Handler;
}) {
  return (
    <div className="flex flex-col gap-2 border-t border-slate-200 pt-5">
      <h3 className="font-semibold text-red-900">Delete permanently</h3>
      <p className="text-sm text-slate-600">
        For privacy requests. Removes this lead and every enquiry from the CRM.
        It cannot be undone.
      </p>
      <ActionForm action={action} leadId={leadId}>
        {(pending) => (
          <>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="confirm"
                value="yes"
                className="size-5"
              />
              I understand this cannot be undone
            </label>
            <button
              type="submit"
              disabled={pending}
              className="min-h-11 self-start rounded-lg border border-red-700 bg-white px-4 font-semibold text-red-800 hover:bg-red-50 disabled:opacity-60"
            >
              Delete lead
            </button>
          </>
        )}
      </ActionForm>
    </div>
  );
}

function OwnerSection({ lead, viewer, members, actions }: LeadActionsProps) {
  if (viewer.role === "admin") {
    return <AssignForm lead={lead} members={members} action={actions.assign} />;
  }
  if (lead.ownerId === null) {
    return (
      <ActionForm action={actions.claim} leadId={lead.id}>
        {(pending) => (
          <button type="submit" disabled={pending} className={PRIMARY}>
            Claim this lead
          </button>
        )}
      </ActionForm>
    );
  }
  return lead.ownerId === viewer.userId ? <p>You own this lead.</p> : null;
}

export function LeadActions(props: LeadActionsProps) {
  const { lead, viewer, actions } = props;
  const isAdmin = viewer.role === "admin";
  const canChangeStatus = isAdmin || lead.ownerId === viewer.userId;
  const othersLead = !isAdmin && lead.ownerId !== null && !canChangeStatus;
  return (
    <aside
      aria-labelledby="actions-heading"
      className="flex flex-col gap-6 rounded-2xl border border-slate-200 bg-white p-6"
    >
      <h2 id="actions-heading" className="text-lg font-semibold">
        Actions
      </h2>
      {canChangeStatus && <StatusForm lead={lead} action={actions.setStatus} />}
      <OwnerSection {...props} />
      {othersLead && (
        <p className="text-sm text-slate-600">
          Only the owner or an admin can change this lead.
        </p>
      )}
      {isAdmin && <DeleteForm leadId={lead.id} action={actions.remove} />}
    </aside>
  );
}
