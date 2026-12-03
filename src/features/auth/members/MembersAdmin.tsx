"use client";

import { useActionState, type ReactNode } from "react";
import type { MemberResult, TeamMember } from "./members";

// T022 — the members admin screen (admins only; the page checks): invite by email and role,
// change a role, deactivate or reactivate. It only offers; the database decides every request.
// members.ts is server-only, so only its types are imported here (erased at build time).

type Handler = (
  previous: MemberResult | null,
  formData: FormData,
) => Promise<MemberResult>;

export interface MemberHandlers {
  readonly invite: Handler;
  readonly changeRole: Handler;
  readonly setActive: Handler;
}

interface MembersAdminProps {
  readonly team: readonly TeamMember[];
  readonly viewerId: string;
  readonly actions: MemberHandlers;
}

const ROLES = [
  ["sales", "Sales"],
  ["admin", "Admin"],
] as const;

const STATUS_LABELS: Readonly<Record<TeamMember["status"], string>> = {
  active: "Active",
  invited: "Invited",
  deactivated: "Deactivated",
};

const FIELD =
  "min-h-11 rounded-lg border border-slate-400 bg-white px-3 text-slate-900";
const BUTTON =
  "min-h-11 rounded-lg border border-indigo-700 bg-white px-4 font-semibold text-indigo-800 hover:bg-indigo-50 disabled:opacity-60";

function Result({ state }: { readonly state: MemberResult | null }) {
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

function InviteForm({ action }: { readonly action: Handler }) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form
      action={formAction}
      aria-label="Invite a member"
      className="mt-6 flex flex-wrap items-end gap-4 rounded-2xl border border-slate-200 bg-white p-5"
    >
      <div className="flex min-w-64 flex-[3_1_16rem] flex-col gap-1.5">
        <label
          htmlFor="invite-email"
          className="text-sm font-semibold text-slate-700"
        >
          Email
        </label>
        <input
          id="invite-email"
          name="email"
          type="email"
          required
          maxLength={254}
          className={FIELD}
        />
      </div>
      <div className="flex flex-[1_1_9rem] flex-col gap-1.5">
        <label
          htmlFor="invite-role"
          className="text-sm font-semibold text-slate-700"
        >
          Role
        </label>
        <select
          id="invite-role"
          name="role"
          defaultValue="sales"
          className={FIELD}
        >
          {ROLES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <button
        type="submit"
        disabled={pending}
        className="min-h-11 rounded-lg bg-indigo-700 px-5 font-semibold text-white hover:bg-indigo-800 disabled:opacity-60"
      >
        Send invitation
      </button>
      <div className="basis-full">
        <Result state={state} />
      </div>
    </form>
  );
}

function RowForm({
  action,
  memberId,
  children,
}: {
  readonly action: Handler;
  readonly memberId: string;
  readonly children: (pending: boolean) => ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form action={formAction} className="flex flex-col gap-1.5">
      <input type="hidden" name="memberId" value={memberId} />
      <div className="flex flex-wrap gap-2">{children(pending)}</div>
      <Result state={state} />
    </form>
  );
}

function MemberRow({
  member,
  isViewer,
  actions,
}: {
  readonly member: TeamMember;
  readonly isViewer: boolean;
  readonly actions: MemberHandlers;
}) {
  const deactivated = member.status === "deactivated";
  return (
    <tr className="border-t border-slate-200 align-top">
      <td className="px-5 py-3.5">
        <span className="font-semibold">{member.email}</span>
        {isViewer && <span className="ml-1 text-slate-600">(you)</span>}
      </td>
      <td className="px-4 py-3.5">
        <RowForm action={actions.changeRole} memberId={member.id}>
          {(pending) => (
            <>
              <select
                name="role"
                defaultValue={member.role}
                aria-label={`Role for ${member.email}`}
                className={FIELD}
              >
                {ROLES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={pending}
                aria-label={`Save role for ${member.email}`}
                className={BUTTON}
              >
                Save
              </button>
            </>
          )}
        </RowForm>
      </td>
      <td className="px-4 py-3.5">{STATUS_LABELS[member.status]}</td>
      <td className="px-5 py-3.5">
        <RowForm action={actions.setActive} memberId={member.id}>
          {(pending) => (
            <>
              <input
                type="hidden"
                name="active"
                value={deactivated ? "true" : "false"}
              />
              <button
                type="submit"
                disabled={pending}
                aria-label={`${deactivated ? "Reactivate" : "Deactivate"} ${member.email}`}
                className={BUTTON}
              >
                {deactivated ? "Reactivate" : "Deactivate"}
              </button>
            </>
          )}
        </RowForm>
      </td>
    </tr>
  );
}

export function MembersAdmin({ team, viewerId, actions }: MembersAdminProps) {
  return (
    <>
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">
        Members
      </h1>
      <p className="mt-1 text-slate-600">
        Invite people by email; they sign in with a one-time link that expires
        after 24 hours. A deactivated member can no longer sign in and keeps
        their leads.
      </p>
      <InviteForm action={actions.invite} />
      <div className="mt-6 overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="w-full min-w-[44rem] border-collapse text-left">
          <caption className="px-5 py-4 text-left text-sm text-slate-600">
            {`${team.length} members`}
          </caption>
          <thead className="bg-slate-100">
            <tr>
              {["Email", "Role", "Status", "Access"].map((head) => (
                <th
                  key={head}
                  scope="col"
                  className="px-4 py-3 font-semibold text-slate-700 first:px-5 last:px-5"
                >
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {team.map((member) => (
              <MemberRow
                key={member.id}
                member={member}
                isViewer={member.id === viewerId}
                actions={actions}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
