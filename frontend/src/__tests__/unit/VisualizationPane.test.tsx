import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// The real viewers pull in heavy WebGL (react-three-fiber) and browser-only
// DigitalJS stacks that don't run under jsdom. They are exercised by their own
// tests; here we stub them so we can isolate the container's view-mode toggle
// state (Requirements 4.3, 4.4).
vi.mock("../../components/Viewer3D", () => ({
  Viewer3D: () => <div data-testid="viewer-3d" />,
}));
vi.mock("../../components/Viewer2D", () => ({
  Viewer2D: () => <div data-testid="viewer-2d" />,
}));

import { VisualizationPane } from "../../components/VisualizationPane";
import {
  normalizeViewMode,
  shows2D,
  shows3D,
  DEFAULT_VIEW_MODE,
} from "../../components/visualizationPaneUtils";

describe("visualizationPaneUtils", () => {
  it("shows3D is true only for 3d and split", () => {
    expect(shows3D("3d")).toBe(true);
    expect(shows3D("split")).toBe(true);
    expect(shows3D("2d")).toBe(false);
  });

  it("shows2D is true only for 2d and split", () => {
    expect(shows2D("2d")).toBe(true);
    expect(shows2D("split")).toBe(true);
    expect(shows2D("3d")).toBe(false);
  });

  it("normalizeViewMode falls back to the default for invalid input", () => {
    expect(normalizeViewMode("3d")).toBe("3d");
    expect(normalizeViewMode("2d")).toBe("2d");
    expect(normalizeViewMode("split")).toBe("split");
    expect(normalizeViewMode("bogus")).toBe(DEFAULT_VIEW_MODE);
    expect(normalizeViewMode(undefined)).toBe(DEFAULT_VIEW_MODE);
  });
});

describe("VisualizationPane view toggle (Req 4.3, 4.4)", () => {
  it("defaults to the 3D layout view", () => {
    render(<VisualizationPane netlist={null} />);
    expect(screen.getByTestId("viewer-3d")).toBeInTheDocument();
    expect(screen.queryByTestId("viewer-2d")).not.toBeInTheDocument();
  });

  it("honors the initial view mode", () => {
    render(<VisualizationPane netlist={null} initialViewMode="2d" />);
    expect(screen.getByTestId("viewer-2d")).toBeInTheDocument();
    expect(screen.queryByTestId("viewer-3d")).not.toBeInTheDocument();
  });

  it("switches between 3D and 2D when the toggle buttons are clicked (Req 4.3)", () => {
    render(<VisualizationPane netlist={null} />);

    fireEvent.click(screen.getByRole("button", { name: "2D Schematic" }));
    expect(screen.getByTestId("viewer-2d")).toBeInTheDocument();
    expect(screen.queryByTestId("viewer-3d")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "3D Layout" }));
    expect(screen.getByTestId("viewer-3d")).toBeInTheDocument();
    expect(screen.queryByTestId("viewer-2d")).not.toBeInTheDocument();
  });

  it("shows both views with equal width in split mode (Req 4.4)", () => {
    render(<VisualizationPane netlist={null} />);

    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(screen.getByTestId("viewer-3d")).toBeInTheDocument();
    expect(screen.getByTestId("viewer-2d")).toBeInTheDocument();

    // Both columns share the same flex basis so the widths are equal.
    const columns = document.querySelectorAll(".visualization-pane__view");
    expect(columns).toHaveLength(2);
    columns.forEach((col) => {
      const { style } = col as HTMLElement;
      // Equal flex-grow + zero basis => the two columns share width equally.
      expect(style.flexGrow).toBe("1");
      expect(style.flexBasis).toBe("0px");
    });
  });

  it("marks the active toggle with aria-pressed", () => {
    render(<VisualizationPane netlist={null} />);
    const splitBtn = screen.getByRole("button", { name: "Split" });
    expect(splitBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(splitBtn);
    expect(splitBtn).toHaveAttribute("aria-pressed", "true");
  });
});
