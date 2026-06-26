/**
 * Pure helpers for the 2D gate-level schematic viewer (Viewer2D).
 *
 * These functions contain no React, DigitalJS, or DOM dependencies so they can
 * be unit-tested in isolation. The viewer relies on them to:
 *
 *  - Detect an empty netlist (zero cells across all modules) so the "no gates
 *    to visualize" path is testable without rendering (Requirement 4.6).
 *  - Clamp the user-controlled zoom level to the supported 25%-400% range
 *    (Requirement 4.2).
 */

// ---------------------------------------------------------------------------
// Zoom limits (Requirement 4.2)
// ---------------------------------------------------------------------------

/** Minimum schematic zoom level (25%). */
export const MIN_ZOOM = 0.25;
/** Maximum schematic zoom level (400%). */
export const MAX_ZOOM = 4;
/** Default schematic zoom level (100%). */
export const DEFAULT_ZOOM = 1;
/** Multiplicative step applied per zoom-in / zoom-out action. */
export const ZOOM_STEP = 1.25;

/**
 * Clamp a desired zoom level to the supported [MIN_ZOOM, MAX_ZOOM] range.
 *
 * Non-finite inputs (NaN, ±Infinity) fall back to the default zoom so the
 * viewer never enters an invalid scale (Requirement 4.2).
 */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return DEFAULT_ZOOM;
  }
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

// ---------------------------------------------------------------------------
// Netlist inspection (Requirement 4.6)
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Count the total number of cells (gates) across all modules in a Yosys JSON
 * netlist.
 *
 * A Yosys netlist has the shape `{ modules: { <name>: { cells: { ... } } } }`.
 * This sums the number of cell entries across every module. Anything that does
 * not match the expected shape contributes zero, so malformed or partial input
 * never throws.
 */
export function countNetlistCells(netlist: unknown): number {
  if (!isPlainObject(netlist)) {
    return 0;
  }
  const modules = netlist.modules;
  if (!isPlainObject(modules)) {
    return 0;
  }

  let total = 0;
  for (const moduleName of Object.keys(modules)) {
    const mod = modules[moduleName];
    if (!isPlainObject(mod)) {
      continue;
    }
    const cells = mod.cells;
    if (isPlainObject(cells)) {
      total += Object.keys(cells).length;
    }
  }
  return total;
}

/**
 * Return true when the netlist contains zero gates to visualize.
 *
 * Requirement 4.6: a successfully synthesized but empty netlist (zero cells)
 * SHALL show a "no gates" message. A null/undefined or structurally empty
 * netlist is likewise treated as having nothing to visualize.
 */
export function isEmptyNetlist(netlist: unknown): boolean {
  return countNetlistCells(netlist) === 0;
}
