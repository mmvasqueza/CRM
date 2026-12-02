import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MembersAdmin, type MemberHandlers } from "./MembersAdmin";
import type { MemberResult, TeamMember } from "./members";

// T022 — the members admin screen: invite by email and role, change a role, deactivate or
// reactivate, every result announced. The screen only offers; the database decides.

const ME = "6f1c2a8e-1111-4a5b-9c3d-000000000001";
const SALES = "6f1c2a8e-2222-4a5b-9c3d-000000000002";
const NEW = "6f1c2a8e-3333-4a5b-9c3d-000000000003";
const GONE = "6f1c2a8e-4444-4a5b-9c3d-000000000004";

const team: TeamMember[] = [
  { id: ME, email: "me@example.com", role: "admin", status: "active" },
  { id: SALES, email: "sales@example.com", role: "sales", status: "active" },
  { id: NEW, email: "new@example.com", role: "sales", status: "invited" },
  { id: GONE, email: "gone@example.com", role: "sales", status: "deactivated" },
];

const ok = (message: string): MemberResult => ({
  success: true,
  data: { message },
  error: null,
});

function handlers(result: MemberResult = ok("Done.")): MemberHandlers {
  return {
    invite: vi.fn(async () => result),
    changeRole: vi.fn(async () => result),
    setActive: vi.fn(async () => result),
  };
}

function show(actions: MemberHandlers = handlers()) {
  render(<MembersAdmin team={team} viewerId={ME} actions={actions} />);
  return actions;
}

const rowOf = (email: string) =>
  within(screen.getByRole("table"))
    .getByText(email)
    .closest("tr") as HTMLElement;

describe("MembersAdmin", () => {
  it("offers to invite by email and role", () => {
    show();

    const invite = screen.getByRole("form", { name: "Invite a member" });
    expect(within(invite).getByLabelText("Email")).toHaveAttribute(
      "type",
      "email",
    );
    expect(within(invite).getByLabelText("Role")).toHaveValue("sales");
    expect(
      within(invite).getByRole("button", { name: "Send invitation" }),
    ).toBeInTheDocument();
  });

  it("lists every member with role and status in words, and marks the viewer", () => {
    show();

    const table = screen.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["Email", "Role", "Status", "Access"]);
    expect(rowOf("me@example.com")).toHaveTextContent("(you)");
    expect(rowOf("sales@example.com")).toHaveTextContent("Active");
    expect(rowOf("new@example.com")).toHaveTextContent("Invited");
    expect(rowOf("gone@example.com")).toHaveTextContent("Deactivated");
    expect(
      within(rowOf("sales@example.com")).getByLabelText(
        "Role for sales@example.com",
      ),
    ).toHaveValue("sales");
    expect(
      within(rowOf("sales@example.com")).getByRole("button", {
        name: "Deactivate sales@example.com",
      }),
    ).toBeInTheDocument();
    expect(
      within(rowOf("gone@example.com")).getByRole("button", {
        name: "Reactivate gone@example.com",
      }),
    ).toBeInTheDocument();
  });

  it("sends the invitation's email and role, then announces the result", async () => {
    const actions = show();

    const invite = screen.getByRole("form", { name: "Invite a member" });
    fireEvent.change(within(invite).getByLabelText("Email"), {
      target: { value: "ana@example.com" },
    });
    fireEvent.change(within(invite).getByLabelText("Role"), {
      target: { value: "admin" },
    });
    fireEvent.click(
      within(invite).getByRole("button", { name: "Send invitation" }),
    );

    expect(await within(invite).findByRole("status")).toHaveTextContent(
      "Done.",
    );
    const [, sent] = vi.mocked(actions.invite).mock.calls[0]!;
    expect(Object.fromEntries(sent)).toEqual({
      email: "ana@example.com",
      role: "admin",
    });
  });

  it("sends a new role and a deactivation for that member only", async () => {
    const actions = show();
    const row = rowOf("sales@example.com");

    fireEvent.change(within(row).getByLabelText("Role for sales@example.com"), {
      target: { value: "admin" },
    });
    fireEvent.click(
      within(row).getByRole("button", {
        name: "Save role for sales@example.com",
      }),
    );
    await vi.waitFor(() => expect(actions.changeRole).toHaveBeenCalled());
    expect(
      Object.fromEntries(vi.mocked(actions.changeRole).mock.calls[0]![1]),
    ).toEqual({
      memberId: SALES,
      role: "admin",
    });

    fireEvent.click(
      within(row).getByRole("button", { name: "Deactivate sales@example.com" }),
    );
    await vi.waitFor(() => expect(actions.setActive).toHaveBeenCalled());
    expect(
      Object.fromEntries(vi.mocked(actions.setActive).mock.calls[0]![1]),
    ).toEqual({
      memberId: SALES,
      active: "false",
    });
  });

  it("asks to reactivate a deactivated member", async () => {
    const actions = show();
    const row = rowOf("gone@example.com");

    fireEvent.click(
      within(row).getByRole("button", { name: "Reactivate gone@example.com" }),
    );

    await vi.waitFor(() => expect(actions.setActive).toHaveBeenCalled());
    expect(
      Object.fromEntries(vi.mocked(actions.setActive).mock.calls[0]![1]),
    ).toEqual({ memberId: GONE, active: "true" });
  });

  it("announces a refusal, such as the last admin, as an alert", async () => {
    show(
      handlers({
        success: false,
        data: null,
        error: {
          code: "LAST_ADMIN",
          message: "The CRM needs at least one active admin.",
        },
      }),
    );
    const row = rowOf("me@example.com");

    fireEvent.click(
      within(row).getByRole("button", { name: "Deactivate me@example.com" }),
    );

    expect(await within(row).findByRole("alert")).toHaveTextContent(
      "The CRM needs at least one active admin.",
    );
  });
});
