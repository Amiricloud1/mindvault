import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { ModalDialog } from "./ModalDialog.js";

function DialogHarness({ preventClose = false }: { preventClose?: boolean }) {
  const [open, setOpen] = React.useState(false);

  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open Dialog
      </button>
      <button type="button">Background Action</button>
      {open && (
        <ModalDialog
          title="Sample Dialog"
          describedBy="sample-desc"
          onClose={() => setOpen(false)}
          preventClose={preventClose}
        >
          <p id="sample-desc">Dialog description</p>
          <input aria-label="First input" type="text" />
          <button type="button">Confirm</button>
        </ModalDialog>
      )}
    </div>
  );
}

describe("ModalDialog", () => {
  it("exposes WCAG ARIA dialog semantics (role, aria-modal, aria-labelledby, aria-describedby)", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);

    await user.click(screen.getByRole("button", { name: "Open Dialog" }));

    const dialog = screen.getByRole("dialog", { name: "Sample Dialog" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-describedby", "sample-desc");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)).toHaveTextContent("Sample Dialog");
  });

  it("traps Tab and Shift+Tab focus inside the modal so background controls are never reached", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);

    await user.click(screen.getByRole("button", { name: "Open Dialog" }));

    const closeBtn = screen.getByRole("button", { name: "Close" });
    const input = screen.getByLabelText("First input");
    const confirmBtn = screen.getByRole("button", { name: "Confirm" });
    const bgBtn = screen.getByRole("button", { name: "Background Action" });

    // Initial focus moves inside dialog
    expect(document.activeElement).toBe(closeBtn);

    await user.tab();
    expect(document.activeElement).toBe(input);

    await user.tab();
    expect(document.activeElement).toBe(confirmBtn);

    // Tabbing past last element wraps to first element inside dialog
    await user.tab();
    expect(document.activeElement).toBe(closeBtn);
    expect(document.activeElement).not.toBe(bgBtn);

    // Shift+Tab from first element wraps back to last element inside dialog
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(confirmBtn);
    expect(document.activeElement).not.toBe(bgBtn);
  });

  it("closes on Escape and restores focus to the trigger button", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);

    const trigger = screen.getByRole("button", { name: "Open Dialog" });
    await user.click(trigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it("blocks Escape, backdrop click, and close button when preventClose is true", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <ModalDialog title="Locked Dialog" onClose={onClose} preventClose>
        <p>Transaction in flight</p>
      </ModalDialog>,
    );

    const dialog = screen.getByRole("dialog");
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();

    await user.keyboard("{Escape}");
    await user.click(dialog.parentElement!);

    expect(onClose).not.toHaveBeenCalled();
  });
});
