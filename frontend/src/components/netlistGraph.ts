/**
 * netlistGraph — pure conversion of a Yosys JSON netlist into a simple graph.
 *
 * This module contains NO React, DOM, or layout-engine dependencies so it can
 * be unit-tested in isolation. The viewer feeds the resulting nodes/edges into
 * ELK (elkjs) for layout and renders them as hand-drawn SVG.
 *
 * Input shape (Yosys `write_json`):
 *   {
 *     modules: {
 *       <moduleName>: {
 *         ports:    { <portName>: { direction: "input"|"output"|"inout", bits: [...] } },
 *         cells:    { <cellName>: { type, port_directions: { <p>: "input"|"output" }, connections: { <p>: [...] } } },
 *         netnames: { <netName>: { bits: [...] } }
 *       }
 *     }
 *   }
 *
 * Bits are integers (net ids) or the string constants "0" / "1" / "x" / "z".
 * A net is driven by whatever output (a module INPUT port, or a cell OUTPUT
 * port) carries that bit, and consumed by inputs carrying the same bit.
 */

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Kind of a graph node. */
export type GraphNodeKind = "input" | "output" | "cell";

/** A node in the simplified schematic graph. */
export interface GraphNode {
  /** Stable id, e.g. "port:clk" or "cell:$and$1". */
  id: string;
  /** Human-readable label drawn inside the node. */
  label: string;
  /** Node category, drives shape/color in the renderer. */
  kind: GraphNodeKind;
  /** Layout width in px. */
  width: number;
  /** Layout height in px. */
  height: number;
}

/** A directed edge from a driver node to a consumer node. */
export interface GraphEdge {
  /** Stable id, e.g. "e0". */
  id: string;
  /** Source (driver) node id. */
  source: string;
  /** Target (consumer) node id. */
  target: string;
}

/** Result of {@link buildNetlistGraph}. */
export interface NetlistGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

// ---------------------------------------------------------------------------
// Node sizing constants
// ---------------------------------------------------------------------------

const CELL_WIDTH = 120;
const CELL_HEIGHT = 40;
const PORT_WIDTH = 90;
const PORT_HEIGHT = 30;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Constant bits never form a routed net edge. */
const CONSTANT_BITS = new Set(["0", "1", "x", "z"]);

/** Stable string key for a single bit, ignoring int-vs-string distinction. */
function bitKey(bit: unknown): string | null {
  if (typeof bit === "number" && Number.isFinite(bit)) {
    return `n${bit}`;
  }
  if (typeof bit === "string") {
    if (CONSTANT_BITS.has(bit)) {
      return null; // constant — not a routed net
    }
    return `n${bit}`;
  }
  return null;
}

function asBitArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// ---------------------------------------------------------------------------
// Top-module selection
// ---------------------------------------------------------------------------

/**
 * Pick the top module: the module whose name is NOT referenced as a cell type
 * by any other module. If every module is referenced (or there is ambiguity),
 * fall back to the first module key.
 */
function pickTopModule(
  modules: Record<string, unknown>,
): { name: string; module: Record<string, unknown> } | null {
  const names = Object.keys(modules);
  if (names.length === 0) {
    return null;
  }

  // Collect every cell type referenced anywhere — these are instantiated
  // sub-modules and therefore not the top.
  const referenced = new Set<string>();
  for (const name of names) {
    const mod = modules[name];
    if (!isPlainObject(mod)) continue;
    const cells = mod.cells;
    if (!isPlainObject(cells)) continue;
    for (const cellName of Object.keys(cells)) {
      const cell = cells[cellName];
      if (isPlainObject(cell) && typeof cell.type === "string") {
        referenced.add(cell.type);
      }
    }
  }

  for (const name of names) {
    if (!referenced.has(name)) {
      const mod = modules[name];
      if (isPlainObject(mod)) {
        return { name, module: mod };
      }
    }
  }

  // Fallback: first module.
  const first = names[0];
  const mod = modules[first];
  return isPlainObject(mod) ? { name: first, module: mod } : null;
}

/** Strip a single leading "$" from a cell type for a friendlier label. */
function cellLabel(type: unknown): string {
  if (typeof type !== "string" || type.length === 0) {
    return "cell";
  }
  return type.startsWith("$") ? type.slice(1) : type;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Count the total number of cells across all modules in a Yosys netlist.
 *
 * Mirrors `viewer2dUtils.countNetlistCells` but kept here so the pure graph
 * module is self-contained. Malformed input contributes zero.
 */
export function countCells(netlist: unknown): number {
  if (!isPlainObject(netlist)) return 0;
  const modules = netlist.modules;
  if (!isPlainObject(modules)) return 0;

  let total = 0;
  for (const name of Object.keys(modules)) {
    const mod = modules[name];
    if (!isPlainObject(mod)) continue;
    const cells = mod.cells;
    if (isPlainObject(cells)) {
      total += Object.keys(cells).length;
    }
  }
  return total;
}

/**
 * Convert a Yosys JSON netlist into a simple directed graph of ports and cells.
 *
 * Nodes:
 *  - One per module port:  id "port:<name>", label = port name, kind from the
 *    port direction ("input"/"output"; "inout" is treated as "input").
 *  - One per cell:         id "cell:<name>", label = cell type without a
 *    leading "$", kind "cell".
 *
 * Edges:
 *  - A driver map is built from each net bit to the node that drives it:
 *    module INPUT ports drive their bits; cell OUTPUT ports drive their bits.
 *  - For every consumer (module OUTPUT ports and cell INPUT ports) an edge
 *    driver -> consumer is added for each shared bit.
 *  - Constant bits ("0"/"1"/"x"/"z") are ignored, and edges are de-duplicated
 *    by (source, target).
 *
 * Malformed or partial input yields an empty (or partial) graph rather than
 * throwing.
 */
export function buildNetlistGraph(netlist: unknown): NetlistGraph {
  const empty: NetlistGraph = { nodes: [], edges: [] };

  if (!isPlainObject(netlist)) return empty;
  const modules = netlist.modules;
  if (!isPlainObject(modules)) return empty;

  const top = pickTopModule(modules);
  if (!top) return empty;

  const nodes: GraphNode[] = [];
  // bit key -> driver node id
  const drivers = new Map<string, string>();
  // consumer node id + bit pairs, recorded for a second pass
  const consumers: Array<{ nodeId: string; bit: string }> = [];

  // --- Module ports -------------------------------------------------------
  const ports = isPlainObject(top.module.ports) ? top.module.ports : {};
  for (const portName of Object.keys(ports)) {
    const port = ports[portName];
    if (!isPlainObject(port)) continue;

    const direction =
      typeof port.direction === "string" ? port.direction : "input";
    // A module INPUT drives the design; a module OUTPUT consumes it.
    const isInput = direction === "input" || direction === "inout";
    const kind: GraphNodeKind = isInput ? "input" : "output";
    const nodeId = `port:${portName}`;

    nodes.push({
      id: nodeId,
      label: portName,
      kind,
      width: PORT_WIDTH,
      height: PORT_HEIGHT,
    });

    const bits = asBitArray(port.bits);
    for (const bit of bits) {
      const key = bitKey(bit);
      if (key === null) continue;
      if (isInput) {
        // Module input drives the net (only the first driver wins).
        if (!drivers.has(key)) drivers.set(key, nodeId);
      } else {
        consumers.push({ nodeId, bit: key });
      }
    }
  }

  // --- Cells --------------------------------------------------------------
  const cells = isPlainObject(top.module.cells) ? top.module.cells : {};
  for (const cellName of Object.keys(cells)) {
    const cell = cells[cellName];
    if (!isPlainObject(cell)) continue;

    const nodeId = `cell:${cellName}`;
    nodes.push({
      id: nodeId,
      label: cellLabel(cell.type),
      kind: "cell",
      width: CELL_WIDTH,
      height: CELL_HEIGHT,
    });

    const portDirections = isPlainObject(cell.port_directions)
      ? cell.port_directions
      : {};
    const connections = isPlainObject(cell.connections)
      ? cell.connections
      : {};

    for (const portName of Object.keys(connections)) {
      const bits = asBitArray(connections[portName]);
      const dir = portDirections[portName];
      const isOutput = dir === "output";

      for (const bit of bits) {
        const key = bitKey(bit);
        if (key === null) continue;
        if (isOutput) {
          if (!drivers.has(key)) drivers.set(key, nodeId);
        } else {
          // Treat anything not explicitly "output" as a consumer (input).
          consumers.push({ nodeId, bit: key });
        }
      }
    }
  }

  // --- Edges (second pass, now that all drivers are known) ----------------
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  let edgeIndex = 0;

  for (const { nodeId, bit } of consumers) {
    const source = drivers.get(bit);
    if (source === undefined) continue;
    if (source === nodeId) continue; // self-loop guard
    const pairKey = `${source}->${nodeId}`;
    if (seen.has(pairKey)) continue;
    seen.add(pairKey);
    edges.push({ id: `e${edgeIndex++}`, source, target: nodeId });
  }

  return { nodes, edges };
}

export default buildNetlistGraph;
