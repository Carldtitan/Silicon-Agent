/**
 * Pure helpers for the Visualization pane container (VisualizationPane).
 *
 * The Visualization_Pane can show one of three view modes (Requirements 4.3,
 * 4.4):
 *
 *   - "3d"    the 3D physical chip layout (Viewer3D)
 *   - "2d"    the 2D gate-level schematic (Viewer2D)
 *   - "split" both views horizontally adjacent with equal width
 *
 * The view-mode logic lives here, free of React / DOM dependencies, so it can
 * be unit-tested in isolation and reused by the component.
 */

/** The three mutually-exclusive view modes of the Visualization pane. */
export type ViewMode = "3d" | "2d" | "split";

/** All view modes in canonical display order. */
export const VIEW_MODES: readonly ViewMode[] = ["3d", "2d", "split"];

/** Default view mode shown when none is supplied. */
export const DEFAULT_VIEW_MODE: ViewMode = "3d";

/** Human-readable label for each view mode (used for toggle buttons). */
export const VIEW_MODE_LABELS: Record<ViewMode, string> = {
  "3d": "3D Layout",
  "2d": "2D Schematic",
  split: "Split",
};

/**
 * Narrow an arbitrary value to a valid {@link ViewMode}, falling back to the
 * default when the input is not a recognized mode. Keeps the component robust
 * against bad `initialViewMode` props without throwing.
 */
export function normalizeViewMode(value: unknown): ViewMode {
  return VIEW_MODES.includes(value as ViewMode)
    ? (value as ViewMode)
    : DEFAULT_VIEW_MODE;
}

/** True when the 3D layout should be rendered in the given mode. */
export function shows3D(mode: ViewMode): boolean {
  return mode === "3d" || mode === "split";
}

/** True when the 2D schematic should be rendered in the given mode. */
export function shows2D(mode: ViewMode): boolean {
  return mode === "2d" || mode === "split";
}
