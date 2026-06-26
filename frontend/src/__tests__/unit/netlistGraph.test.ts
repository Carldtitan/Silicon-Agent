// Unit tests for the pure netlist -> graph builder used by Viewer2D.
// These exercise only buildNetlistGraph / countCells; ELK layout (async and
// heavy) is intentionally not tested here.

import { describe, it, expect } from "vitest";
import { buildNetlistGraph, countCells } from "../../components/netlistGraph";

// A tiny module: input `a` drives net 2, a $not cell consumes net 2 on its
// input `A` and drives net 3 on its output `Y`, and module output `b` consumes
// net 3. Expected: port + cell nodes and edges a -> cell -> b.
const tinyNetlist = {
  modules: {
    top: {
      ports: {
        a: { direction: "input", bits: [2] },
        b: { direction: "output", bits: [3] },
      },
      cells: {
        g0: {
          type: "$not",
          port_directions: { A: "input", Y: "output" },
          connections: { A: [2], Y: [3] },
        },
      },
      netnames: {
        a: { bits: [2] },
        b: { bits: [3] },
      },
    },
  },
};

describe("countCells", () => {
  it("counts cells across the netlist and tolerates malformed input", () => {
    expect(countCells(tinyNetlist)).toBe(1);
    expect(countCells(null)).toBe(0);
    expect(countCells({})).toBe(0);
    expect(countCells({ modules: { top: { cells: {} } } })).toBe(0);
  });
});

describe("buildNetlistGraph", () => {
  it("creates a node per port and per cell", () => {
    const { nodes } = buildNetlistGraph(tinyNetlist);

    const byId = new Map(nodes.map((n) => [n.id, n]));
    expect(byId.size).toBe(3);

    const inputPort = byId.get("port:a");
    expect(inputPort).toBeDefined();
    expect(inputPort?.kind).toBe("input");
    expect(inputPort?.label).toBe("a");

    const outputPort = byId.get("port:b");
    expect(outputPort).toBeDefined();
    expect(outputPort?.kind).toBe("output");

    const cell = byId.get("cell:g0");
    expect(cell).toBeDefined();
    expect(cell?.kind).toBe("cell");
    // Leading "$" is stripped from the cell type for the label.
    expect(cell?.label).toBe("not");

    // Every node has positive layout dimensions.
    for (const n of nodes) {
      expect(n.width).toBeGreaterThan(0);
      expect(n.height).toBeGreaterThan(0);
    }
  });

  it("wires input -> cell and cell -> output edges", () => {
    const { edges } = buildNetlistGraph(tinyNetlist);

    const pairs = edges.map((e) => `${e.source}->${e.target}`);
    // Input-driven net (2) reaches the cell input.
    expect(pairs).toContain("port:a->cell:g0");
    // Cell output net (3) reaches the module output port.
    expect(pairs).toContain("cell:g0->port:b");

    // Edge ids are unique.
    const ids = new Set(edges.map((e) => e.id));
    expect(ids.size).toBe(edges.length);
  });

  it("ignores constant bits and deduplicates edges", () => {
    const netlist = {
      modules: {
        top: {
          ports: {
            in: { direction: "input", bits: [4] },
            out: { direction: "output", bits: [5] },
          },
          cells: {
            // Two input ports both consume net 4 -> only one a->cell edge.
            buf: {
              type: "$and",
              port_directions: { A: "input", B: "input", Y: "output" },
              // B uses a constant "1" which must not create an edge.
              connections: { A: [4], B: ["1"], Y: [5] },
            },
          },
        },
      },
    };

    const { edges } = buildNetlistGraph(netlist);
    const pairs = edges.map((e) => `${e.source}->${e.target}`);

    expect(pairs.filter((p) => p === "port:in->cell:buf")).toHaveLength(1);
    expect(pairs).toContain("cell:buf->port:out");
    // No edge should originate from a constant bit.
    expect(edges.length).toBe(2);
  });

  it("returns an empty graph for malformed input", () => {
    expect(buildNetlistGraph(null)).toEqual({ nodes: [], edges: [] });
    expect(buildNetlistGraph({})).toEqual({ nodes: [], edges: [] });
    expect(buildNetlistGraph({ modules: {} })).toEqual({ nodes: [], edges: [] });
  });

  it("picks the top module not referenced as a cell type", () => {
    const netlist = {
      modules: {
        // `child` is instantiated by `parent`, so `parent` is the top.
        parent: {
          ports: { p: { direction: "input", bits: [1] } },
          cells: {
            u0: {
              type: "child",
              port_directions: { x: "input" },
              connections: { x: [1] },
            },
          },
        },
        child: {
          ports: { x: { direction: "input", bits: [7] } },
          cells: {},
        },
      },
    };

    const { nodes } = buildNetlistGraph(netlist);
    // Top is `parent`: it has port `p` and cell `u0`.
    expect(nodes.some((n) => n.id === "port:p")).toBe(true);
    expect(nodes.some((n) => n.id === "cell:u0")).toBe(true);
    // `child`'s internals are not included.
    expect(nodes.some((n) => n.id === "port:x")).toBe(false);
  });
});
