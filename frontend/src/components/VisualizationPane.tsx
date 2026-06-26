/**
 * VisualizationPane — center-pane container that hosts the 3D physical chip
 * layout (Viewer3D) and the 2D gate-level schematic (Viewer2D).
 *
 * It owns the view-mode toggle state and renders the underlying viewers
 * accordingly, passing through their respective props unchanged:
 *
 *   - "3d"    only the 3D layout (Viewer3D)
 *   - "2d"    only the 2D schematic (Viewer2D)
 *   - "split" both views horizontally adjacent with equal width
 *
 * Switching modes is an instant React state update (well within the 1-second
 * requirement) since both viewers manage their own data/rendering.
 *
 * Requirements:
 * - 4.3: A toggle switches between the 3D layout and the 2D schematic within
 *        1 second.
 * - 4.4: A split-view option displays both the 3D layout and the 2D schematic
 *        horizontally adjacent with equal width within the center pane.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

import type { GDSIIMesh } from "../types";
import { Viewer3D } from "./Viewer3D";
import { Viewer2D } from "./Viewer2D";
import {
  DEFAULT_VIEW_MODE,
  VIEW_MODES,
  VIEW_MODE_LABELS,
  normalizeViewMode,
  shows2D,
  shows3D,
  type ViewMode,
} from "./visualizationPaneUtils";

export interface VisualizationPaneProps {
  // ----- 3D layout (Viewer3D) pass-through props -----
  /** Pre-computed mesh for the active design; omit/null for demo mode. */
  meshData?: GDSIIMesh | null;
  /** Controlled per-layer visibility map for the 3D viewer. */
  visibleLayers?: Record<string, boolean>;
  /** Callback invoked when a 3D layer visibility checkbox is toggled. */
  onLayerToggle?: (layerName: string) => void;

  // ----- 2D schematic (Viewer2D) pass-through props -----
  /** Yosys JSON netlist to visualize; `null` shows the empty-state message. */
  netlist?: Record<string, unknown> | null;

  // ----- Container configuration -----
  /** Initial view mode; defaults to the 3D layout. */
  initialViewMode?: ViewMode;
}

export function VisualizationPane({
  meshData,
  visibleLayers,
  onLayerToggle,
  netlist = null,
  initialViewMode,
}: VisualizationPaneProps) {
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    normalizeViewMode(initialViewMode ?? DEFAULT_VIEW_MODE),
  );

  const selectMode = useCallback((mode: ViewMode) => setViewMode(mode), []);

  // When a real layout arrives (meshData transitions from null/undefined to a
  // mesh), surface the 3D view so the user sees it immediately. The manual
  // 3D/2D/Split toggle stays fully functional afterwards.
  const hadMeshRef = useRef<boolean>(meshData != null);
  useEffect(() => {
    const hasMesh = meshData != null;
    if (hasMesh && !hadMeshRef.current) {
      setViewMode((current) => (shows3D(current) ? current : "3d"));
    }
    hadMeshRef.current = hasMesh;
  }, [meshData]);

  const show3D = shows3D(viewMode);
  const show2D = shows2D(viewMode);
  const isSplit = viewMode === "split";

  return (
    <div className="visualization-pane" style={styles.container}>
      <div
        className="visualization-pane__toolbar"
        style={styles.toolbar}
        role="group"
        aria-label="Visualization view mode"
      >
        {VIEW_MODES.map((mode) => {
          const active = mode === viewMode;
          return (
            <button
              key={mode}
              type="button"
              className={`visualization-pane__toggle${
                active ? " visualization-pane__toggle--active" : ""
              }`}
              onClick={() => selectMode(mode)}
              aria-pressed={active}
              data-mode={mode}
              style={{
                ...styles.toggleButton,
                ...(active ? styles.toggleButtonActive : null),
              }}
            >
              {VIEW_MODE_LABELS[mode]}
            </button>
          );
        })}
      </div>

      <div
        className={`visualization-pane__body${
          isSplit ? " visualization-pane__body--split" : ""
        }`}
        style={styles.body}
      >
        {show3D && (
          <div
            className="visualization-pane__view visualization-pane__view--3d"
            data-view="3d"
            style={isSplit ? styles.splitColumn : styles.fullColumn}
          >
            <Viewer3D
              meshData={meshData}
              visibleLayers={visibleLayers}
              onLayerToggle={onLayerToggle}
            />
          </div>
        )}

        {show2D && (
          <div
            className="visualization-pane__view visualization-pane__view--2d"
            data-view="2d"
            style={isSplit ? styles.splitColumn : styles.fullColumn}
          >
            <Viewer2D netlist={netlist} />
          </div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    width: "100%",
    minWidth: 0,
    background: "#1e1e1e",
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    padding: "4px 8px",
    background: "#252526",
    borderBottom: "1px solid #333",
  },
  toggleButton: {
    background: "#2d2d2d",
    color: "#ccc",
    border: "1px solid #3c3c3c",
    borderRadius: 3,
    padding: "2px 10px",
    cursor: "pointer",
    fontSize: 12,
  },
  toggleButtonActive: {
    background: "#0e639c",
    color: "#fff",
    border: "1px solid #0e639c",
  },
  body: {
    display: "flex",
    flexDirection: "row",
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // In split mode each view takes an equal half of the pane width (Req 4.4).
  splitColumn: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    height: "100%",
    overflow: "hidden",
    borderRight: "1px solid #333",
  },
  fullColumn: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    height: "100%",
    overflow: "hidden",
  },
};

export default VisualizationPane;
