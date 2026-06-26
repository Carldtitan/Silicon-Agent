// Feature: silicon-agent, Property 1: For any sequence of panel resize
// operations (drag deltas) applied to the three-column layout, no panel SHALL
// have a width below 200 pixels, and the sum of all panel widths SHALL equal
// the total viewport width.
//
// Validates: Requirements 1.3, 1.4
//
// This file complements panelResize.prop.test.ts by exercising the *sequence*
// dimension of Property 1: a panel resize is not a single proposal but a stream
// of drag deltas, each of which re-clamps the layout. The invariants (fills the
// viewport, every pane >= 200px) must hold after every step of the sequence,
// not just for an isolated proposal.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  clampPanelSizes,
  percentToPx,
  minSizePercent,
  fitsMinimum,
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

/**
 * Apply a single "drag delta" to a 3-column layout: shift `deltaPercent` from
 * one pane boundary to its neighbour, then clamp/normalize. This models the
 * cumulative effect of a user dragging a resize handle one increment.
 */
function applyDelta(
  current: number[],
  boundary: number, // 0 => between pane 0 and 1, 1 => between pane 1 and 2
  deltaPercent: number,
  viewportWidth: number,
): number[] {
  const proposed = [...current];
  // Move width across the chosen boundary; clamp will reconcile minimums.
  proposed[boundary] += deltaPercent;
  proposed[boundary + 1] -= deltaPercent;
  return clampPanelSizes(proposed, viewportWidth);
}

/** Assert the two halves of Property 1 hold for a clamped layout. */
function assertInvariants(
  result: number[],
  viewportWidth: number,
  expectMinimum: boolean,
): void {
  // (a) Widths fill the viewport exactly: percentages sum to 100.
  expect(Math.abs(sum(result) - 100)).toBeLessThanOrEqual(EPS_PERCENT);

  if (expectMinimum) {
    // (b) Every pane is at least the 200px minimum.
    for (const pct of result) {
      const px = percentToPx(pct, viewportWidth);
      expect(px).toBeGreaterThanOrEqual(MIN_PANEL_PX - EPS_PX);
    }
  }
}

describe("Property 1: Panel resize preserves minimum width", () => {
  // Validates: Requirements 1.3, 1.4
  //
  // Single proposal, viewport guaranteed wide enough to fit 3 * 200 = 600px:
  // clamping fills the viewport exactly and keeps every pane >= 200px.
  it("3 panes (wide viewport): clamp fills viewport and keeps every pane >= 200px", () => {
    fc.assert(
      fc.property(
        fc.tuple(
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
        ),
        fc.integer({ min: 600, max: 4000 }),
        (proposed, viewportWidth) => {
          const result = clampPanelSizes([...proposed], viewportWidth);
          assertInvariants(result, viewportWidth, /* expectMinimum */ true);
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 1.3, 1.4
  //
  // The core of this file: apply a *sequence* of drag deltas to the three-column
  // layout, re-clamping after each one, and assert the invariants hold after
  // every single step (not just at the end).
  it("3 panes (wide viewport): invariants hold after every step of a drag-delta sequence", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 600, max: 4000 }),
        fc.array(
          fc.record({
            boundary: fc.integer({ min: 0, max: 1 }),
            // Deltas can be large/negative — drags overshoot the minimums and
            // the clamp must keep the layout legal regardless.
            deltaPercent: fc.double({
              min: -90,
              max: 90,
              noNaN: true,
              noDefaultInfinity: true,
            }),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        (viewportWidth, deltas) => {
          // Start from the default 33/34/33 layout and normalize it once.
          let current = clampPanelSizes([...DEFAULT_PANEL_PERCENTS], viewportWidth);
          assertInvariants(current, viewportWidth, true);

          for (const { boundary, deltaPercent } of deltas) {
            current = applyDelta(current, boundary, deltaPercent, viewportWidth);
            // After each drag increment the layout remains legal.
            assertInvariants(current, viewportWidth, true);
            expect(current).toHaveLength(3);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 1.3, 1.4 — too-narrow viewport fallback.
  //
  // When the viewport cannot physically fit 3 panes at 200px (e.g. < 600px),
  // the 200px guarantee is impossible. Property 1's "fills the viewport" half
  // still holds: clamp returns an even split summing to 100%.
  it("3 panes (narrow viewport < 600px): widths sum to 100% via even-split fallback", () => {
    fc.assert(
      fc.property(
        fc.tuple(
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 0.01, max: 1000, noNaN: true, noDefaultInfinity: true }),
        ),
        // Strictly below the 3 * 200 = 600px threshold.
        fc.integer({ min: 3, max: 3 * MIN_PANEL_PX - 1 }),
        (proposed, viewportWidth) => {
          // Precondition: this viewport genuinely cannot fit the minimums.
          expect(fitsMinimum(3, viewportWidth)).toBe(false);

          const result = clampPanelSizes([...proposed], viewportWidth);
          assertInvariants(result, viewportWidth, /* expectMinimum */ false);

          // Even split: every pane is exactly 100/3 %.
          const expected = 100 / 3;
          for (const pct of result) {
            expect(Math.abs(pct - expected)).toBeLessThanOrEqual(EPS_PERCENT);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // Validates: Requirements 1.3, 1.4 — narrow-viewport sequence stays legal.
  //
  // Even when dragging within a too-narrow viewport, every step still fills the
  // viewport exactly (the achievable half of the invariant).
  it("3 panes (narrow viewport): drag-delta sequence keeps widths summing to 100%", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 3 * MIN_PANEL_PX - 1 }),
        fc.array(
          fc.record({
            boundary: fc.integer({ min: 0, max: 1 }),
            deltaPercent: fc.double({
              min: -90,
              max: 90,
              noNaN: true,
              noDefaultInfinity: true,
            }),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        (viewportWidth, deltas) => {
          let current = clampPanelSizes([...DEFAULT_PANEL_PERCENTS], viewportWidth);
          for (const { boundary, deltaPercent } of deltas) {
            current = applyDelta(current, boundary, deltaPercent, viewportWidth);
            assertInvariants(current, viewportWidth, /* expectMinimum */ false);
            expect(current).toHaveLength(3);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // Validates: Requirements 1.3, 1.4 — minSizePercent is the px minimum in %.
  //
  // Cross-check the helper used by the clamp: percentToPx(minSizePercent(w), w)
  // round-trips back to the pixel minimum for any sufficiently wide viewport.
  it("minSizePercent round-trips to the 200px minimum", () => {
    fc.assert(
      fc.property(fc.integer({ min: 200, max: 8000 }), (viewportWidth) => {
        const minPct = minSizePercent(viewportWidth);
        const px = percentToPx(minPct, viewportWidth);
        expect(Math.abs(px - MIN_PANEL_PX)).toBeLessThanOrEqual(EPS_PX);
      }),
      { numRuns: 200 },
    );
  });

  // Sanity example: the default 33/34/33 layout is valid at a typical desktop
  // viewport and preserved by clamping.
  it("default layout is preserved at a typical desktop viewport", () => {
    const viewportWidth = 1440;
    const result = clampPanelSizes([...DEFAULT_PANEL_PERCENTS], viewportWidth);
    assertInvariants(result, viewportWidth, true);
  });
});
