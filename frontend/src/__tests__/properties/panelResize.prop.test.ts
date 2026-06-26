// Feature: silicon-agent, Property 1: For any sequence of panel resize
// operations (drag deltas) applied to the three-column layout, no panel SHALL
// have a width below 200 pixels, and the sum of all panel widths SHALL equal
// the total viewport width.
//
// Validates: Requirements 1.3, 1.4

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  clampPanelSizes,
  percentToPx,
  MIN_PANEL_PX,
  DEFAULT_PANEL_PERCENTS,
} from "../../components/panelLayout";

// Tolerance for floating point comparisons of percentages / pixels.
const EPS_PERCENT = 1e-6;
const EPS_PX = 1e-6;

/** Sum helper. */
function sum(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

describe("Property 1: Panel resize preserves minimum width", () => {
  // Validates: Requirements 1.3, 1.4
  //
  // For the three-column layout with a viewport wide enough to fit every pane
  // at its 200px minimum, any proposed pane sizes (arbitrary positive numbers,
  // simulating the cumulative effect of drag deltas) clamp to a layout that
  // (a) sums to 100% (fills the viewport exactly) and
  // (b) keeps every pane >= 200px.
  it("3 panes: clamped layout fills viewport and keeps every pane >= 200px", () => {
    fc.assert(
      fc.property(
        fc.tuple(
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
        ),
        // Viewport guaranteed to fit 3 * 200 = 600px minimums.
        fc.integer({ min: 600, max: 4000 }),
        (proposed, viewportWidth) => {
          const result = clampPanelSizes([...proposed], viewportWidth);

          // (a) Widths fill the viewport exactly: percentages sum to 100.
          expect(Math.abs(sum(result) - 100)).toBeLessThanOrEqual(EPS_PERCENT);

          // (b) Every pane is at least the 200px minimum.
          for (const pct of result) {
            const px = percentToPx(pct, viewportWidth);
            expect(px).toBeGreaterThanOrEqual(MIN_PANEL_PX - EPS_PX);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 1.3, 1.4 — generalized to N panes.
  it("N panes: clamped layout fills viewport and keeps every pane >= 200px", () => {
    fc.assert(
      fc.property(
        // 2..8 panes of arbitrary positive proposed sizes.
        fc
          .integer({ min: 2, max: 8 })
          .chain((n) =>
            fc.tuple(
              fc.constant(n),
              fc.array(
                fc.double({
                  min: 0.01,
                  max: 1000,
                  noNaN: true,
                  noDefaultInfinity: true,
                }),
                { minLength: n, maxLength: n },
              ),
            ),
          ),
        fc.integer({ min: 200, max: 6000 }),
        ([n, proposed], rawWidth) => {
          // Ensure the viewport can fit every pane at the minimum so the
          // 200px guarantee is physically achievable.
          const viewportWidth = Math.max(rawWidth, n * MIN_PANEL_PX);
          const result = clampPanelSizes([...proposed], viewportWidth);

          expect(result).toHaveLength(n);
          expect(Math.abs(sum(result) - 100)).toBeLessThanOrEqual(EPS_PERCENT);

          for (const pct of result) {
            const px = percentToPx(pct, viewportWidth);
            expect(px).toBeGreaterThanOrEqual(MIN_PANEL_PX - EPS_PX);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 1.3, 1.4 — degenerate (too-narrow) viewport.
  //
  // When the viewport cannot physically fit every pane at 200px, the 200px
  // guarantee is impossible, so we only require that widths still fill the
  // viewport exactly (the even-split fallback summing to 100%).
  it("too-narrow viewport: widths sum to 100% (even split fallback)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 8 }).chain((n) =>
          fc.record({
            n: fc.constant(n),
            proposed: fc.array(
              fc.double({
                min: 0.01,
                max: 1000,
                noNaN: true,
                noDefaultInfinity: true,
              }),
              { minLength: n, maxLength: n },
            ),
            viewportWidth: fc.integer({ min: n, max: n * MIN_PANEL_PX - 1 }),
          }),
        ),
        ({ n, proposed, viewportWidth }) => {
          const result = clampPanelSizes([...proposed], viewportWidth);

          expect(result).toHaveLength(n);
          // Widths still fill the viewport exactly.
          expect(Math.abs(sum(result) - 100)).toBeLessThanOrEqual(EPS_PERCENT);
          // Even split fallback: every pane equal.
          const expected = 100 / n;
          for (const pct of result) {
            expect(Math.abs(pct - expected)).toBeLessThanOrEqual(EPS_PERCENT);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // Sanity example: the default 33/34/33 layout is already valid at a typical
  // desktop viewport and is preserved by clamping.
  it("default layout is preserved at a typical desktop viewport", () => {
    const viewportWidth = 1440;
    const result = clampPanelSizes([...DEFAULT_PANEL_PERCENTS], viewportWidth);
    expect(Math.abs(sum(result) - 100)).toBeLessThanOrEqual(EPS_PERCENT);
    for (const pct of result) {
      expect(percentToPx(pct, viewportWidth)).toBeGreaterThanOrEqual(
        MIN_PANEL_PX - EPS_PX,
      );
    }
  });
});
