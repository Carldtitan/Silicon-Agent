import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  validateClockPeriod,
  CLOCK_PERIOD_MIN,
  CLOCK_PERIOD_MAX,
  CLOCK_PERIOD_RANGE_ERROR,
} from "../../components/chatPanelUtils";
import {
  SpecModeControls,
  DEFAULT_CELL_LIBRARIES,
} from "../../components/SpecModeControls";

describe("validateClockPeriod", () => {
  it("accepts integers at the boundaries [1, 100000]", () => {
    expect(validateClockPeriod(CLOCK_PERIOD_MIN)).toEqual({
      valid: true,
      value: CLOCK_PERIOD_MIN,
    });
    expect(validateClockPeriod(CLOCK_PERIOD_MAX)).toEqual({
      valid: true,
      value: CLOCK_PERIOD_MAX,
    });
    expect(validateClockPeriod("42")).toEqual({ valid: true, value: 42 });
  });

  it("rejects values below the minimum", () => {
    const result = validateClockPeriod(0);
    expect(result.valid).toBe(false);
    expect(result.error).toBe(CLOCK_PERIOD_RANGE_ERROR);
    expect(result.value).toBeUndefined();
  });

  it("rejects values above the maximum", () => {
    expect(validateClockPeriod(CLOCK_PERIOD_MAX + 1).valid).toBe(false);
    expect(validateClockPeriod("100001").valid).toBe(false);
  });

  it("rejects non-integers (decimals)", () => {
    expect(validateClockPeriod(1.5).valid).toBe(false);
    expect(validateClockPeriod("1.5").valid).toBe(false);
  });

  it("rejects non-numeric and blank strings", () => {
    expect(validateClockPeriod("abc").valid).toBe(false);
    expect(validateClockPeriod("").valid).toBe(false);
    expect(validateClockPeriod("  ").valid).toBe(false);
    expect(validateClockPeriod("1e3").valid).toBe(false);
  });

  it("rejects non-finite numbers", () => {
    expect(validateClockPeriod(NaN).valid).toBe(false);
    expect(validateClockPeriod(Infinity).valid).toBe(false);
  });

  it("trims surrounding whitespace on valid input", () => {
    expect(validateClockPeriod("  100  ")).toEqual({ valid: true, value: 100 });
  });
});

describe("SpecModeControls", () => {
  it("renders the clock period input, cell library dropdown, and trigger buttons (Req 5.3)", () => {
    render(<SpecModeControls />);
    expect(screen.getByLabelText("Clock period (ns)")).toBeInTheDocument();
    expect(screen.getByLabelText("Cell library")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lint" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Simulate" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Synthesize" }),
    ).toBeInTheDocument();
  });

  it("populates the dropdown with the default cell libraries", () => {
    render(<SpecModeControls />);
    for (const lib of DEFAULT_CELL_LIBRARIES) {
      expect(
        screen.getByRole("option", { name: lib.label }),
      ).toBeInTheDocument();
    }
  });

  it("shows an inline error and suppresses the callback for invalid input (Req 5.4)", () => {
    const onClockPeriodChange = vi.fn();
    render(<SpecModeControls onClockPeriodChange={onClockPeriodChange} />);
    const input = screen.getByLabelText("Clock period (ns)");

    fireEvent.change(input, { target: { value: "0" } });
    expect(screen.getByRole("alert")).toHaveTextContent(CLOCK_PERIOD_RANGE_ERROR);
    expect(onClockPeriodChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");
  });

  it("clears the error and fires the callback for valid input (Req 5.4)", () => {
    const onClockPeriodChange = vi.fn();
    render(<SpecModeControls onClockPeriodChange={onClockPeriodChange} />);
    const input = screen.getByLabelText("Clock period (ns)");

    fireEvent.change(input, { target: { value: "abc" } });
    expect(screen.queryByRole("alert")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "25" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onClockPeriodChange).toHaveBeenLastCalledWith(25);
  });

  it("notifies on cell library selection", () => {
    const onCellLibraryChange = vi.fn();
    render(<SpecModeControls onCellLibraryChange={onCellLibraryChange} />);
    fireEvent.change(screen.getByLabelText("Cell library"), {
      target: { value: "sky130" },
    });
    expect(onCellLibraryChange).toHaveBeenCalledWith("sky130");
  });

  it("invokes the manual trigger callbacks (Req 5.3)", () => {
    const onTriggerLint = vi.fn();
    const onTriggerSimulation = vi.fn();
    const onTriggerSynthesis = vi.fn();
    render(
      <SpecModeControls
        onTriggerLint={onTriggerLint}
        onTriggerSimulation={onTriggerSimulation}
        onTriggerSynthesis={onTriggerSynthesis}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Lint" }));
    fireEvent.click(screen.getByRole("button", { name: "Simulate" }));
    fireEvent.click(screen.getByRole("button", { name: "Synthesize" }));
    expect(onTriggerLint).toHaveBeenCalledTimes(1);
    expect(onTriggerSimulation).toHaveBeenCalledTimes(1);
    expect(onTriggerSynthesis).toHaveBeenCalledTimes(1);
  });

  it("disables all controls when disabled", () => {
    render(<SpecModeControls disabled />);
    expect(screen.getByLabelText("Clock period (ns)")).toBeDisabled();
    expect(screen.getByLabelText("Cell library")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Lint" })).toBeDisabled();
  });
});
