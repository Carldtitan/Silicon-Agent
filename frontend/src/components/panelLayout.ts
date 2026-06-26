// Pure layout helpers for the three-column resizable IDE layout.
//
// These functions contain the panel sizing logic in a side-effect-free form so
// they can be unit/property tested in isolation (see Property 1: "Panel resize
// preserves minimum width" — Requirements 1.3, 1.4).
//
// The panel widths are expressed as percentages of the parent group (which is
// how react-resizable-panels represents layouts), but the minimum-width
// constraint is specified in pixels (200px per Requirement 1.3). The helpers
// convert between the two using the current viewport width.

/** Minimum width of any single pane, in pixels (Requirement 1.3, 1.4). */
export const MIN_PANEL_PX = 200;

/**
 * Viewport width (px) below which the three panes stack vertically instead of
 * laying out as horizontal resizable columns (Requirement 1.6).
 */
export const STACK_BREAKPOINT_PX = 600;

/** Default pane widths as percentages (Requirement 1.1). */
export const DEFAULT_PANEL_PERCENTS: readonly [number, number, number] = [33, 34, 33];

/**
 * Default pane widths for the 4-pane IDE layout
 * (Files / Code / Visualization / Chat), as percentages.
 */
export const DEFAULT_PANEL_PERCENTS_4: readonly [number, number, number, number] = [
  15, 30, 35, 20,
];

/** Convert a pixel width to a percentage of the given viewport width. */
export function pxToPercent(px: number, viewportWidth: number): number {
  if (viewportWidth <= 0) return 0;
  return (px / viewportWidth) * 100;
}

/** Convert a percentage of the viewport into a pixel width. */
export function percentToPx(percent: number, viewportWidth: number): number {
  return (percent / 100) * viewportWidth;
}

/**
 * The minimum panel size expressed as a percentage of the viewport.
 *
 * react-resizable-panels v4 accepts numeric pixel values for `minSize`, but
 * exposing the percentage form keeps the clamping math below self-contained and
 * testable without a DOM.
 */
export function minSizePercent(
  viewportWidth: number,
  minPx: number = MIN_PANEL_PX,
): number {
  return pxToPercent(minPx, viewportWidth);
}

/**
 * Returns true when the layout cannot fit every pane at its minimum width.
 *
 * When this is true the 200px-per-pane guarantee is physically impossible, so
 * {@link clampPanelSizes} falls back to an equal split (which still satisfies
 * the "widths sum to the viewport" half of Property 1).
 */
export function fitsMinimum(
  paneCount: number,
  viewportWidth: number,
  minPx: number = MIN_PANEL_PX,
): boolean {
  return paneCount * minPx <= viewportWidth;
}

/**
 * Clamp and normalize a proposed set of panel sizes (in percent) so that:
 *   1. every panel is at least `minPx` wide (when the viewport can fit them), and
 *   2. the panel sizes always sum to 100% (i.e. exactly fill the viewport).
 *
 * This is the pure core of the resize behavior described by Requirements 1.3
 * and 1.4: dragging a handle proposes new sizes, and this function reconciles
 * them against the minimum-width constraint by borrowing the deficit from the
 * panes that still have room to give.
 *
 * @param sizesPercent Proposed pane sizes as percentages (need not sum to 100).
 * @param viewportWidth Current viewport width in pixels (used to derive the
 *   pixel minimum as a percentage).
 * @param minPx Minimum width per pane in pixels; defaults to {@link MIN_PANEL_PX}.
 * @returns Normalized pane sizes as percentages that sum to 100.
 */
export function clampPanelSizes(
  sizesPercent: number[],
  viewportWidth: number,
  minPx: number = MIN_PANEL_PX,
): number[] {
  const n = sizesPercent.length;
  if (n === 0) return [];

  // Normalize the proposal to sum to 100 first. Treat non-positive/degenerate
  // totals as an even split so the result is always well defined.
  const total = sizesPercent.reduce((acc, s) => acc + (s > 0 ? s : 0), 0);
  let result =
    total > 0 ? sizesPercent.map((s) => ((s > 0 ? s : 0) / total) * 100) : evenSplit(n);

  // If the viewport cannot fit every pane at the minimum, an equal split is the
  // best achievable layout that still fills the viewport exactly.
  if (!fitsMinimum(n, viewportWidth, minPx)) {
    return evenSplit(n);
  }

  const minPct = minSizePercent(viewportWidth, minPx);

  // Iteratively raise any below-minimum pane up to the minimum, borrowing the
  // deficit proportionally from panes that are above the minimum. At most `n`
  // passes are required for this to converge.
  for (let iter = 0; iter < n; iter++) {
    const belowIdx: number[] = [];
    for (let i = 0; i < n; i++) {
      if (result[i] < minPct - 1e-9) belowIdx.push(i);
    }
    if (belowIdx.length === 0) break;

    let deficit = 0;
    for (const i of belowIdx) {
      deficit += minPct - result[i];
      result[i] = minPct;
    }

    const aboveIdx: number[] = [];
    let pool = 0;
    for (let i = 0; i < n; i++) {
      if (result[i] > minPct + 1e-9) {
        aboveIdx.push(i);
        pool += result[i] - minPct;
      }
    }
    if (pool <= 0) break; // nothing left to borrow from; already balanced

    for (const i of aboveIdx) {
      const reducible = result[i] - minPct;
      result[i] -= deficit * (reducible / pool);
    }
  }

  return result;
}

/** Equal split of 100% across `n` panes. */
function evenSplit(n: number): number[] {
  if (n <= 0) return [];
  return new Array<number>(n).fill(100 / n);
}
