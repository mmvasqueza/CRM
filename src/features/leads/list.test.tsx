import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LeadList } from "./LeadList";
import type { LeadPage, LeadRow, ListParams, MemberOption } from "./queries";

// T019 — the lead list screen as the owner approved it (T018): search + status/owner filters,
// newest first, 25 a page with a way to the next, an empty state (AC12, AC16, AC19, AC20).

const SALES = "6f1c2a8e-1111-4a5b-9c3d-000000000001";
const ADMIN = "6f1c2a8e-2222-4a5b-9c3d-000000000002";
const GONE = "6f1c2a8e-3333-4a5b-9c3d-000000000003";

const members: MemberOption[] = [
  { id: ADMIN, email: "admin@example.com", active: true },
  { id: GONE, email: "gone@example.com", active: false },
  { id: SALES, email: "sales@example.com", active: true },
];

function row(n: number, extra: Partial<LeadRow> = {}): LeadRow {
  return {
    id: `0b0e5d8c-6f2a-4c55-9b7a-${String(n).padStart(12, "0")}`,
    name: `Person ${n}`,
    email: `person${n}@example.com`,
    company: `Company ${n}`,
    receivedAt: "2026-11-30T16:22:00.000Z",
    status: "new",
    ownerId: null,
    ownerEmail: null,
    enquiries: 1,
    ...extra,
  };
}

function page(rows: LeadRow[], total: number, n = 1): LeadPage {
  return {
    rows,
    total,
    page: n,
    pageCount: Math.max(1, Math.ceil(total / 25)),
    members,
  };
}

function show(result: LeadPage, params: ListParams = { page: result.page }) {
  return render(<LeadList result={result} params={params} />);
}

describe("LeadList", () => {
  it("has a labelled search and status/owner filters holding the current values", () => {
    show(page([row(1)], 1), {
      page: 1,
      q: "rivas",
      status: "contacted",
      owner: "unassigned",
    });

    expect(
      screen.getByRole("heading", { level: 1, name: "Leads" }),
    ).toBeInTheDocument();
    const search = screen.getByRole("search", { name: "Find leads" });
    expect(
      within(search).getByLabelText("Search name, email or company"),
    ).toHaveValue("rivas");
    expect(within(search).getByLabelText("Status")).toHaveValue("contacted");
    expect(within(search).getByLabelText("Owner")).toHaveValue("unassigned");
    expect(
      within(search).getByRole("button", { name: "Search" }),
    ).toHaveAttribute("type", "submit");
    expect(within(search).getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      "/leads",
    );
  });

  it("offers every status and every member as filters, deactivated members marked", () => {
    show(page([row(1)], 1));

    const status = screen.getByLabelText("Status");
    expect(
      within(status)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Any status", "New", "Contacted", "Qualified", "Disqualified"]);
    const owner = screen.getByLabelText("Owner");
    expect(
      within(owner)
        .getAllByRole("option")
        .map((option) => [option.getAttribute("value"), option.textContent]),
    ).toEqual([
      ["", "Anyone"],
      ["unassigned", "Unassigned"],
      ["me", "Me"],
      [ADMIN, "admin@example.com"],
      [GONE, "gone@example.com (deactivated)"],
      [SALES, "sales@example.com"],
    ]);
  });

  it("shows per lead: name (link), company, email, received time, status word and owner", () => {
    show(
      page(
        [
          row(1, {
            ownerId: SALES,
            ownerEmail: "sales@example.com",
            status: "qualified",
          }),
          row(2, { enquiries: 3 }),
        ],
        2,
      ),
    );

    const table = screen.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Name", "Company", "Email", "Received", "Status", "Owner"]);
    const [, first, second] = within(table).getAllByRole("row");
    expect(
      within(first!).getByRole("link", { name: "Person 1" }),
    ).toHaveAttribute("href", `/leads/${row(1).id}`);
    expect(first).toHaveTextContent("Company 1");
    expect(first).toHaveTextContent("person1@example.com");
    expect(within(first!).getByText("30 Nov 2026, 10:22")).toHaveAttribute(
      "datetime",
      "2026-11-30T16:22:00.000Z",
    );
    expect(first).toHaveTextContent("Qualified");
    expect(first).toHaveTextContent("sales@example.com");
    expect(first).not.toHaveTextContent("enquiries");
    expect(second).toHaveTextContent("Unassigned");
    expect(second).toHaveTextContent("3 enquiries");
  });

  it("never calls an assigned lead Unassigned when its owner is not in the member list (L246)", () => {
    show(page([row(1, { ownerId: GONE, ownerEmail: null })], 1));

    const [, first] = within(screen.getByRole("table")).getAllByRole("row");
    expect(first).toHaveTextContent("Former member");
    expect(first).not.toHaveTextContent("Unassigned");
  });

  it("says which leads are shown out of how many", () => {
    show(page([row(1), row(2)], 27, 2));

    expect(screen.getByRole("table")).toHaveAccessibleName(
      "Showing 26–27 of 27 leads",
    );
  });

  it("links to the next page with the same search and filters, and none back from page 1", () => {
    show(page([row(1)], 60, 1), {
      page: 1,
      q: "ana maría",
      status: "new",
      owner: ADMIN,
    });

    const pages = screen.getByRole("navigation", { name: "Pages" });
    expect(pages).toHaveTextContent("Page 1 of 3");
    expect(within(pages).queryByRole("link", { name: /Newer/ })).toBeNull();
    expect(within(pages).getByRole("link", { name: /Older/ })).toHaveAttribute(
      "href",
      `/leads?q=ana+mar%C3%ADa&status=new&owner=${ADMIN}&page=2`,
    );
  });

  it("links back to the newer page and none further on the last page", () => {
    show(page([row(1)], 60, 3), { page: 3, status: "new" });

    const pages = screen.getByRole("navigation", { name: "Pages" });
    expect(within(pages).getByRole("link", { name: /Newer/ })).toHaveAttribute(
      "href",
      "/leads?status=new&page=2",
    );
    expect(within(pages).queryByRole("link", { name: /Older/ })).toBeNull();
  });

  it("drops page=1 from the link to the first page", () => {
    show(page([row(1)], 60, 2), { page: 2 });

    expect(screen.getByRole("link", { name: /Newer/ })).toHaveAttribute(
      "href",
      "/leads",
    );
  });

  it("says “No leads yet” when there are none at all", () => {
    show(page([], 0));

    expect(
      screen.getByRole("heading", { name: "No leads yet" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });

  it("says “No leads match this search” with a way to clear it when filters find nothing", () => {
    show(page([], 0), { page: 1, q: "nobody" });

    expect(
      screen.getByRole("heading", { name: "No leads match this search" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Clear the search" }),
    ).toHaveAttribute("href", "/leads");
  });

  it.each([
    ["a status", { status: "qualified" as const }],
    ["an owner", { owner: "unassigned" }],
  ])("treats %s alone as a search that found nothing", (_what, filter) => {
    show(page([], 0), { page: 1, ...filter });

    expect(
      screen.getByRole("heading", { name: "No leads match this search" }),
    ).toBeInTheDocument();
  });

  it("offers the first page when the page asked for is past the end", () => {
    show(page([], 30, 7), { page: 7, status: "new" });

    expect(
      screen.getByRole("heading", { name: "This page is empty" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to the first page" }),
    ).toHaveAttribute("href", "/leads?status=new");
  });
});
