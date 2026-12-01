import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LeadActions, type LeadActionHandlers } from "./LeadActions";
import type { ActionResult } from "./lead-actions";
import type { MemberOption } from "./queries";

// T021 — the actions panel as the owner approved it (T018 sketch): who sees which action, and the
// result of each, announced. The panel only offers; the database still decides (actions.test.ts).

const LEAD = "0b0e5d8c-6f2a-4c55-9b7a-000000000001";
const ME = "6f1c2a8e-1111-4a5b-9c3d-000000000001";
const OTHER = "6f1c2a8e-2222-4a5b-9c3d-000000000002";
const GONE = "6f1c2a8e-3333-4a5b-9c3d-000000000003";

const members: MemberOption[] = [
  { id: ME, email: "me@example.com", active: true },
  { id: OTHER, email: "other@example.com", active: true },
  { id: GONE, email: "gone@example.com", active: false },
];

const ok = (message: string): ActionResult => ({
  success: true,
  data: { message },
  error: null,
});

function handlers(result: ActionResult = ok("Done.")): LeadActionHandlers {
  return {
    claim: vi.fn(async () => result),
    setStatus: vi.fn(async () => result),
    assign: vi.fn(async () => result),
    remove: vi.fn(async () => result),
  };
}

function show(
  view: {
    role: "admin" | "sales";
    ownerId: string | null;
    status?: "new" | "contacted" | "qualified" | "disqualified";
  },
  actions: LeadActionHandlers = handlers(),
) {
  render(
    <LeadActions
      lead={{ id: LEAD, status: view.status ?? "new", ownerId: view.ownerId }}
      viewer={{ userId: ME, role: view.role }}
      members={members}
      actions={actions}
    />,
  );
  return actions;
}

const panel = () => screen.getByRole("complementary", { name: "Actions" });

describe("LeadActions for a sales member", () => {
  it("offers to claim an unassigned lead, and no status, assign or delete", () => {
    show({ role: "sales", ownerId: null });

    expect(
      within(panel()).getByRole("button", { name: "Claim this lead" }),
    ).toBeInTheDocument();
    expect(within(panel()).queryByLabelText("Status")).toBeNull();
    expect(within(panel()).queryByLabelText("Owner")).toBeNull();
    expect(
      within(panel()).queryByRole("button", { name: /Delete/ }),
    ).toBeNull();
  });

  it("lets the owner change the status, and says they own it", () => {
    show({ role: "sales", ownerId: ME, status: "contacted" });

    expect(within(panel()).getByLabelText("Status")).toHaveValue("contacted");
    expect(panel()).toHaveTextContent("You own this lead.");
    expect(
      within(panel()).queryByRole("button", { name: "Claim this lead" }),
    ).toBeNull();
  });

  it("explains that someone else's lead is theirs to change, with nothing to press", () => {
    show({ role: "sales", ownerId: OTHER });

    expect(within(panel()).queryByRole("button")).toBeNull();
    expect(panel()).toHaveTextContent(
      "Only the owner or an admin can change this lead.",
    );
  });
});

describe("LeadActions for an admin", () => {
  it("offers status, assign (Unassigned or an active member) and delete on any lead", () => {
    show({ role: "admin", ownerId: OTHER, status: "qualified" });

    expect(within(panel()).getByLabelText("Status")).toHaveValue("qualified");
    const owner = within(panel()).getByLabelText("Owner");
    expect(owner).toHaveValue(OTHER);
    expect(
      within(owner)
        .getAllByRole("option")
        .map((option) => [option.getAttribute("value"), option.textContent]),
    ).toEqual([
      ["", "Unassigned"],
      [ME, "me@example.com"],
      [OTHER, "other@example.com"],
    ]);
    expect(
      within(panel()).getByRole("checkbox", {
        name: "I understand this cannot be undone",
      }),
    ).not.toBeChecked();
    expect(
      within(panel()).getByRole("button", { name: "Delete lead" }),
    ).toBeInTheDocument();
  });

  it("keeps a deactivated owner selected and marked, never shown as Unassigned (L257)", () => {
    show({ role: "admin", ownerId: GONE });

    const owner = within(panel()).getByLabelText("Owner");
    expect(owner).toHaveValue(GONE);
    expect(
      within(owner).getByRole("option", { selected: true }),
    ).toHaveTextContent("gone@example.com (deactivated)");
    // Only the current owner: other deactivated members are never offered.
    expect(within(owner).getAllByRole("option")).toHaveLength(4);
  });
});

describe("submitting", () => {
  it("sends the lead and the chosen status, then announces the result", async () => {
    const actions = show(
      { role: "sales", ownerId: ME },
      handlers(ok("Status changed to Qualified.")),
    );

    fireEvent.change(within(panel()).getByLabelText("Status"), {
      target: { value: "qualified" },
    });
    fireEvent.click(
      within(panel()).getByRole("button", { name: "Save status" }),
    );

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Status changed to Qualified.",
    );
    const [, sent] = vi.mocked(actions.setStatus).mock.calls[0]!;
    expect(Object.fromEntries(sent)).toEqual({
      leadId: LEAD,
      status: "qualified",
    });
  });

  it("announces a refusal as an alert, in the plan's words", async () => {
    show(
      { role: "sales", ownerId: null },
      handlers({
        success: false,
        data: null,
        error: {
          code: "ALREADY_TAKEN",
          message: "This lead was already taken.",
        },
      }),
    );

    fireEvent.click(
      within(panel()).getByRole("button", { name: "Claim this lead" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This lead was already taken.",
    );
  });

  it("sends the new owner, and the confirmation only when the box is ticked", async () => {
    const actions = show({ role: "admin", ownerId: null });

    fireEvent.change(within(panel()).getByLabelText("Owner"), {
      target: { value: OTHER },
    });
    fireEvent.click(within(panel()).getByRole("button", { name: "Assign" }));
    await screen.findAllByRole("status");
    const [, assigned] = vi.mocked(actions.assign).mock.calls[0]!;
    expect(Object.fromEntries(assigned)).toEqual({
      leadId: LEAD,
      ownerId: OTHER,
    });

    fireEvent.click(
      within(panel()).getByRole("checkbox", {
        name: "I understand this cannot be undone",
      }),
    );
    fireEvent.click(
      within(panel()).getByRole("button", { name: "Delete lead" }),
    );
    await vi.waitFor(() => expect(actions.remove).toHaveBeenCalled());
    const [, removed] = vi.mocked(actions.remove).mock.calls[0]!;
    expect(Object.fromEntries(removed)).toEqual({
      leadId: LEAD,
      confirm: "yes",
    });
  });
});
