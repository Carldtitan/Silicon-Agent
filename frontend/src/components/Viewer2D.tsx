/**
 * Viewer2D — 2D gate-level schematic viewer.
 *
 * Renders a Yosys JSON netlist as an interactive gate-level schematic using a
 * fully self-contained pipeline:
 *
 *   1. `buildNetlistGraph` (pure, see ./netlistGraph) converts the Yosys netlist
 *      into a simple graph of port/cell nodes and driver→consumer edges.
 *   2. `elkjs` lays the graph out left-to-right (layered algorithm).
 *   3. The layout is drawn as hand-rolled SVG: a <rect>+<text> per node and a
 *      <polyline> per edge following ELK's bend points, with an arrowhead.
 *
 * This replaces the previous `digitaljs` + `yosys2digitaljs` renderer, which
 * relied on an AMD/UMD module stack that conflicts with Vite ("Can only have
 * one anonymous define call per script file").
 *
 * Behavior is preserved:
 *  - Pan (drag) and zoom between 25% and 400% of the default scale (Req 4.2).
 *  - On layout failure, an error banner describes the reason while the
 *    previously rendered schematic is retained if one exists (Req 4.5).
 *  - A netlist containing zero gates shows a "no gates to visualize" message
 *    (Req 4.6).
 *
 * Layout runs asynchronously; a render-token guard discards stale results when
 * a newer netlist arrives or the component unmounts.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import ELK from "elkjs/lib/elk.bundled.js";

import { buildNetlistGraph } from "./netlistGraph";
import type { GraphNodeKind } from "./netlistGraph";
import {
  DEFAULT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEP,
  clampZoom,
  isEmptyNetlist,
} from "./viewer2dUtils";

// ---------------------------------------------------------------------------
// Laid-out geometry produced from an ELK layout result.
// ---------------------------------------------------------------------------

interface LaidOutNode {
  id: string;
  label: string;
  kind: GraphNodeKind;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LaidOutEdge {
  id: string;
  /** Polyline points "x,y x,y ..." following ELK bend points. */
  points: string;
}

interface LayoutResult {
  width: number;
  height: number;
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
}

// Minimal structural types for the ELK layout result we consume.
interface ElkPoint {
  x: number;
  y: number;
}
interface ElkEdgeSection {
  startPoint: ElkPoint;
  endPoint: ElkPoint;
  bendPoints?: ElkPoint[];
}
interface ElkLaidOutChild {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}
interface ElkLaidOutEdge {
  id: string;
  sections?: ElkEdgeSection[];
}
interface ElkLaidOutGraph {
  width?: number;
  height?: number;
  children?: ElkLaidOutChild[];
  edges?: ElkLaidOutEdge[];
}

export interface Viewer2DProps {
  /** Yosys JSON netlist to visualize. `null` shows the empty-state message. */
  netlist: Record<string, unknown> | null;
}

// A single ELK instance is reused across renders.
const elk = new ELK();

const ELK_LAYOUT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.spacing.nodeNode": "40",
  "elk.layered.spacing.nodeNodeBetweenLayers": "60",
  // Fixed seed so the same netlist always lays out identically (ELK's layer
  // sweep is otherwise seeded non-deterministically).
  "elk.randomSeed": "1",
};

export function Viewer2D({ netlist }: Viewer2DProps) {
  // Scrollable host that contains the rendered SVG. Scrolling and drag-to-pan
  // provide panning in any direction (Req 4.2).
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Guards against stale async layouts updating after unmount / newer netlist.
  const renderTokenRef = useRef(0);

  const [zoom, setZoom] = useState<number>(DEFAULT_ZOOM);
  const [rendering, setRendering] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  // The laid-out schematic; retained across failed re-renders (Req 4.5).
  const [layout, setLayout] = useState<LayoutResult | null>(null);

  const empty = isEmptyNetlist(netlist);
  const hasRender = layout !== null;

  // Convert + lay out whenever the netlist changes.
  useEffect(() => {
    // Nothing to render for an empty / zero-gate netlist (Req 4.6).
    if (empty) {
      setLayout(null);
      setError(null);
      setRendering(false);
      return;
    }

    const token = ++renderTokenRef.current;
    let cancelled = false;
    setRendering(true);
    setError(null);

    (async () => {
      try {
        const graph = buildNetlistGraph(netlist);

        const elkGraph = {
          id: "root",
          layoutOptions: ELK_LAYOUT_OPTIONS,
          children: graph.nodes.map((n) => ({
            id: n.id,
            width: n.width,
            height: n.height,
          })),
          edges: graph.edges.map((e) => ({
            id: e.id,
            sources: [e.source],
            targets: [e.target],
          })),
        };

        const laidOut = (await elk.layout(elkGraph)) as ElkLaidOutGraph;

        if (cancelled || token !== renderTokenRef.current) return;

        // Index original node metadata (label/kind) by id.
        const meta = new Map(graph.nodes.map((n) => [n.id, n]));

        const nodes: LaidOutNode[] = (laidOut.children ?? []).map((c) => {
          const info = meta.get(c.id);
          return {
            id: c.id,
            label: info?.label ?? c.id,
            kind: info?.kind ?? "cell",
            x: c.x ?? 0,
            y: c.y ?? 0,
            width: c.width ?? info?.width ?? 0,
            height: c.height ?? info?.height ?? 0,
          };
        });

        const edges: LaidOutEdge[] = (laidOut.edges ?? []).map((e) => {
          const section = e.sections?.[0];
          const pts: ElkPoint[] = section
            ? [
                section.startPoint,
                ...(section.bendPoints ?? []),
                section.endPoint,
              ]
            : [];
          return {
            id: e.id,
            points: pts.map((p) => `${p.x},${p.y}`).join(" "),
          };
        });

        setLayout({
          width: laidOut.width ?? 0,
          height: laidOut.height ?? 0,
          nodes,
          edges,
        });
        setError(null);
        setRendering(false);
      } catch (err) {
        if (cancelled || token !== renderTokenRef.current) return;
        // Retain the previously displayed view (if any) and surface the reason.
        setError(err instanceof Error ? err.message : String(err));
        setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [netlist, empty]);

  // Bump the render token on unmount so any in-flight layout is discarded.
  useEffect(() => {
    return () => {
      renderTokenRef.current++;
    };
  }, []);

  const zoomIn = useCallback(() => setZoom((z) => clampZoom(z * ZOOM_STEP)), []);
  const zoomOut = useCallback(() => setZoom((z) => clampZoom(z / ZOOM_STEP)), []);
  const zoomReset = useCallback(() => setZoom(DEFAULT_ZOOM), []);

  // Drag-to-pan: dragging the canvas adjusts the scroll position so the user
  // can pan in any direction (Req 4.2). Native scrollbars also pan.
  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const host = scrollRef.current;
    if (!host) return;
    panStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: host.scrollLeft,
      scrollTop: host.scrollTop,
    };
    host.setPointerCapture?.(e.pointerId);
  }, []);

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const host = scrollRef.current;
    const pan = panStateRef.current;
    if (!host || !pan.active) return;
    host.scrollLeft = pan.scrollLeft - (e.clientX - pan.startX);
    host.scrollTop = pan.scrollTop - (e.clientY - pan.startY);
  }, []);

  const endPan = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const host = scrollRef.current;
    panStateRef.current.active = false;
    host?.releasePointerCapture?.(e.pointerId);
  }, []);

  const zoomPercent = Math.round(zoom * 100);

  // Padding around the diagram so nodes/edges aren't flush against the edge.
  const PAD = 20;
  const svgWidth = layout ? (layout.width + PAD * 2) * zoom : 0;
  const svgHeight = layout ? (layout.height + PAD * 2) * zoom : 0;
  const viewBox = layout
    ? `${-PAD} ${-PAD} ${layout.width + PAD * 2} ${layout.height + PAD * 2}`
    : "0 0 0 0";

  return (
    <div className="viewer2d" style={styles.container}>
      <div className="viewer2d__toolbar" style={styles.toolbar}>
        <span style={styles.title}>Schematic</span>
        <div style={styles.zoomControls}>
          <button
            type="button"
            onClick={zoomOut}
            disabled={!hasRender || zoom <= MIN_ZOOM}
            aria-label="Zoom out"
            style={styles.zoomButton}
          >
            −
          </button>
          <span style={styles.zoomLabel} aria-label="Zoom level">
            {zoomPercent}%
          </span>
          <button
            type="button"
            onClick={zoomIn}
            disabled={!hasRender || zoom >= MAX_ZOOM}
            aria-label="Zoom in"
            style={styles.zoomButton}
          >
            +
          </button>
          <button
            type="button"
            onClick={zoomReset}
            disabled={!hasRender}
            aria-label="Reset zoom"
            style={styles.zoomButton}
          >
            Reset
          </button>
        </div>
      </div>

      {error !== null && (
        <div className="viewer2d__error" role="alert" style={styles.errorBanner}>
          Could not render the schematic: {error}
          {hasRender ? " Showing the previous view." : ""}
        </div>
      )}

      <div style={styles.stage}>
        <div
          ref={scrollRef}
          className="viewer2d__scroll"
          style={styles.scroll}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPan}
          onPointerLeave={endPan}
        >
          {layout && (
            <svg
              className="viewer2d__svg"
              width={svgWidth}
              height={svgHeight}
              viewBox={viewBox}
              style={styles.svg}
              role="img"
              aria-label="Gate-level schematic"
            >
              <defs>
                <marker
                  id="viewer2d-arrow"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#7a7a7a" />
                </marker>
              </defs>

              {layout.edges.map((edge) =>
                edge.points ? (
                  <polyline
                    key={edge.id}
                    points={edge.points}
                    fill="none"
                    stroke="#7a7a7a"
                    strokeWidth={1.5}
                    markerEnd="url(#viewer2d-arrow)"
                  />
                ) : null,
              )}

              {layout.nodes.map((node) => {
                const fill =
                  node.kind === "cell"
                    ? "#0e639c"
                    : node.kind === "input"
                      ? "#2d7d46"
                      : "#a35200";
                const stroke =
                  node.kind === "cell"
                    ? "#1f8fd6"
                    : node.kind === "input"
                      ? "#3fae62"
                      : "#d17a1f";
                return (
                  <g key={node.id} transform={`translate(${node.x},${node.y})`}>
                    <rect
                      width={node.width}
                      height={node.height}
                      rx={6}
                      ry={6}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={1.5}
                    />
                    <text
                      x={node.width / 2}
                      y={node.height / 2}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={12}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      fill="#f4f4f4"
                    >
                      {node.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        {empty && (
          <div
            className="viewer2d__empty"
            role="status"
            style={styles.overlayMessage}
          >
            No gates to visualize.
          </div>
        )}

        {rendering && !hasRender && !empty && (
          <div
            className="viewer2d__loading"
            role="status"
            style={styles.overlayMessage}
          >
            Rendering schematic…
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
    justifyContent: "space-between",
    padding: "4px 8px",
    background: "#252526",
    color: "#ccc",
    fontSize: 12,
    borderBottom: "1px solid #333",
  },
  title: {
    fontWeight: 600,
    letterSpacing: 0.5,
  },
  zoomControls: {
    display: "flex",
    alignItems: "center",
    gap: 6,
  },
  zoomButton: {
    background: "#0e639c",
    color: "#fff",
    border: "none",
    borderRadius: 3,
    padding: "2px 8px",
    cursor: "pointer",
    fontSize: 12,
    minWidth: 24,
  },
  zoomLabel: {
    minWidth: 42,
    textAlign: "center",
    fontVariantNumeric: "tabular-nums",
  },
  errorBanner: {
    padding: "6px 10px",
    background: "#5a1d1d",
    color: "#f3b0b0",
    fontSize: 12,
    borderBottom: "1px solid #803030",
  },
  stage: {
    position: "relative",
    flex: 1,
    minHeight: 0,
  },
  scroll: {
    position: "absolute",
    inset: 0,
    overflow: "auto",
    cursor: "grab",
    background: "#1b1b1b",
  },
  svg: {
    display: "block",
  },
  overlayMessage: {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "#888",
    fontSize: 14,
    pointerEvents: "none",
  },
};

export default Viewer2D;
