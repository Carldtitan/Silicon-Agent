// Unit tests for the pure Viewer2D helpers: empty-netlist detection
// (Requirement 4.6) and zoom clamping to the 25%-400% range (Requirement 4.2).

import { describe, it, expect } from "vitest";
import {
  DEFAULT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  countNetlistCells,
  isEmptyNetlist,
} from "../../components/viewer2dUtils";

describe("countNetlistCells", () => {
  it("returns 0 for null / undefined / non-object input", () => {
    expect(countNetlistCells(null)).toBe(0);
    expect(countNetlistCells(undefined)).toBe(0);
    expect(countNetlistCells(42)).toBe(0);
    expect(countNetlistCells("netlist")).toBe(0);
    expect(countNetlistCells([])).toBe(0);
  });

  it("returns 0 when there are no modules", () => {
    expect(countNetlistCells({})).toBe(0);
    expect(countNetlistCells({ modules: {} })).toBe(0);
    expect(countNetlistCells({ modules: null })).toBe(0);
  });

  it("returns 0 when modules have no cells", () => {
    expect(
      countNetlistCells({ modules: { top: { ports: {}, cells: {} } } }),
    ).toBe(0);
    expect(countNetlistCells({ modules: { top: {} } })).toBe(0);
  });

  it("counts cells within a single module", () => {
    const netlist = {
      modules: {
        top: {
          cells: { g0: { type: "$and" }, g1: { type: "$or" }, g2: { type: "$not" } },
        },
      },
    };
    expect(countNetlistCells(netlist)).toBe(3);
  });

  it("sums cells across multiple modules", () => {
    const netlist = {
      modules: {
        a: { cells: { x0: {}, x1: {} } },
        b: { cells: { y0: {} } },
        c: { cells: {} },
      },
    };
    expect(countNetlistCells(netlist)).toBe(3);
  });

  it("ignores malformed module / cell shapes without throwing", () => {
    const netlist = {
      modules: {
        good: { cells: { c0: {} } },
        bogus: "not-a-module",
        nocells: { cells: 5 },
      },
    };
    expect(countNetlistCells(netlist)).toBe(1);
  });
});

describe("isEmptyNetlist", () => {
  it("is true for null and structurally empty netlists (Req 4.6)", () => {
    expect(isEmptyNetlist(null)).toBe(true);
    expect(isEmptyNetlist({})).toBe(true);
    expect(isEmptyNetlist({ modules: {} })).toBe(true);
    expect(isEmptyNetlist({ modules: { top: { cells: {} } } })).toBe(true);
  });

  it("is false when at least one gate is present", () => {
    expect(isEmptyNetlist({ modules: { top: { cells: { g0: {} } } } })).toBe(
      false,
    );
  });
});

describe("clampZoom", () => {
  it("returns values already within range unchanged", () => {
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(0.5)).toBe(0.5);
    expect(clampZoom(2)).toBe(2);
  });

  it("clamps below the minimum to MIN_ZOOM (25%)", () => {
    expect(clampZoom(0.1)).toBe(MIN_ZOOM);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(-3)).toBe(MIN_ZOOM);
  });

  it("clamps above the maximum to MAX_ZOOM (400%)", () => {
    expect(clampZoom(5)).toBe(MAX_ZOOM);
    expect(clampZoom(1000)).toBe(MAX_ZOOM);
  });

  it("keeps the exact boundaries", () => {
    expect(clampZoom(MIN_ZOOM)).toBe(MIN_ZOOM);
    expect(clampZoom(MAX_ZOOM)).toBe(MAX_ZOOM);
  });

  it("falls back to the default for non-finite input", () => {
    expect(clampZoom(Number.NaN)).toBe(DEFAULT_ZOOM);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(DEFAULT_ZOOM);
    expect(clampZoom(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_ZOOM);
  });
});
