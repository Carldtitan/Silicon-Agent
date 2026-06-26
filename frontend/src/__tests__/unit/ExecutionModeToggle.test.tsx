import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  ExecutionModeToggle,
  DEFAULT_EXECUTION_MODE,
  EXECUTION_MODE_LABELS,
} from "../../components/ExecutionModeToggle";

describe("ExecutionModeToggle", () => {
  it("defaults to Agent_Mode on initial load (Req 6.1)", () => {
    render(<ExecutionModeToggle />);
    expect(DEFAULT_EXECUTION_MODE).toBe("agent");
    expect(screen.getByRole("button", { name: "Agent" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Manual" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("switches mode immediately and reports via onChange when not running (Req 6.1)", () => {
    const onChange = vi.fn();
    render(<ExecutionModeToggle onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Manual" }));

    expect(onChange).toHaveBeenCalledWith("manual");
    expect(screen.getByRole("button", { name: "Manual" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("does nothing when selecting the already-active mode", () => {
    const onChange = vi.fn();
    render(<ExecutionModeToggle onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("honours a controlled mode without managing its own state", () => {
    const onChange = vi.fn();
    render(<ExecutionModeToggle mode="manual" onChange={onChange} />);

    expect(screen.getByRole("button", { name: "Manual" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Clicking reports the change but does not flip local state (parent owns it).
    fireEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(onChange).toHaveBeenCalledWith("agent");
    expect(screen.getByRole("button", { name: "Manual" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("surfaces a confirmation instead of switching mid-run (Req 6.4, 6.5)", () => {
    const onChange = vi.fn();
    const onConfirmSwitch = vi.fn();
    render(
      <ExecutionModeToggle
        isRunning
        onChange={onChange}
        onConfirmSwitch={onConfirmSwitch}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Manual" }));

    // Change is deferred: no callbacks yet, mode unchanged, confirm dialog shown.
    expect(onChange).not.toHaveBeenCalled();
    expect(onConfirmSwitch).not.toHaveBeenCalled();
    expect(
      screen.getByRole("alertdialog", { name: "Confirm execution mode switch" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agent" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("applies the switch on confirmation mid-run (Req 6.4, 6.5)", () => {
    const onChange = vi.fn();
    const onConfirmSwitch = vi.fn();
    render(
      <ExecutionModeToggle
        isRunning
        onChange={onChange}
        onConfirmSwitch={onConfirmSwitch}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Manual" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch to Manual" }));

    expect(onChange).toHaveBeenCalledWith("manual");
    expect(onConfirmSwitch).toHaveBeenCalledWith("manual");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("cancels the switch and leaves the mode unchanged mid-run", () => {
    const onChange = vi.fn();
    const onConfirmSwitch = vi.fn();
    render(
      <ExecutionModeToggle
        isRunning
        onChange={onChange}
        onConfirmSwitch={onConfirmSwitch}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Manual" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onChange).not.toHaveBeenCalled();
    expect(onConfirmSwitch).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agent" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("disables both toggle buttons when disabled", () => {
    render(<ExecutionModeToggle disabled />);
    expect(screen.getByRole("button", { name: "Agent" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Manual" })).toBeDisabled();
  });

  it("exposes labels for both execution modes", () => {
    expect(EXECUTION_MODE_LABELS).toEqual({ agent: "Agent", manual: "Manual" });
  });
});
