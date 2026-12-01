import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import CrmError from "./error";

// T019 — the CRM's error screen: announced at once, says nothing about the failure's internals,
// and "Try again" asks Next.js to fetch and render the page again.

describe("CrmError", () => {
  it("announces a plain message, never the error's own text", () => {
    render(
      <CrmError error={new Error("relation leads: 57P01")} retry={vi.fn()} />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("We could not load this page.");
    expect(alert).not.toHaveTextContent("57P01");
  });

  it("tries again when the button is pressed", () => {
    const retry = vi.fn();
    render(<CrmError error={new Error("boom")} retry={retry} />);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(retry).toHaveBeenCalledTimes(1);
  });
});
