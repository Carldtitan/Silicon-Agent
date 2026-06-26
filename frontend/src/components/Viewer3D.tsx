// 3D physical chip layout viewer.
//
// Renders a GDSII_Mesh supplied via props as a stack of colored, extruded
// layers using React Three Fiber + drei. Supports orbit / zoom / pan via
// OrbitControls and per-layer visibility toggles.
//
// This viewer shows ONLY the `meshData` passed in by the parent — there is no
// demo auto-fetch. When no mesh is provided it renders a neutral empty state.
//
// Requirements: 3.1, 3.2, 3.4, 3.6
//
// The pure logic (visibility filtering, mesh descriptor generation, schema
// validation) lives in ./gdsiiMesh so it can be tested independently.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";

import type { GDSIIMesh, Viewer3DProps } from "../types";
import {
  allLayersVisible,
  filterVisibleLayers,
  toMeshDescriptors,
  type MeshDescriptor,
} from "./gdsiiMesh";

// Default camera distance from origin; zoom is constrained to 10%-1000% of it.
const CAMERA_POSITION: [number, number, number] = [40, 40, 40];
const DEFAULT_DISTANCE = Math.hypot(...CAMERA_POSITION);
const MIN_DISTANCE = DEFAULT_DISTANCE * 0.1; // 10%
const MAX_DISTANCE = DEFAULT_DISTANCE * 10; // 1000%

// One full Y-axis revolution per 10 seconds (Requirement 3.3).
const AUTO_ROTATE_RAD_PER_SEC = (2 * Math.PI) / 10;

/**
 * Props for the Viewer3D component. Extends the shared {@link Viewer3DProps}
 * contract. The fields are optional here so the component can run with no data
 * (empty state) and manage its own visibility state when the parent does not.
 */
export type Viewer3DComponentProps = Partial<Viewer3DProps>;

// ---------------------------------------------------------------------------
// Single extruded layer mesh
// ---------------------------------------------------------------------------

function buildLayerGeometry(descriptor: MeshDescriptor): THREE.ExtrudeGeometry {
  const shapes = descriptor.polygons.map((polygon) => {
    const shape = new THREE.Shape();
    polygon.forEach(([x, y], index) => {
      if (index === 0) {
        shape.moveTo(x, y);
      } else {
        shape.lineTo(x, y);
      }
    });
    shape.closePath();
    return shape;
  });

  return new THREE.ExtrudeGeometry(shapes, {
    depth: descriptor.depth,
    bevelEnabled: false,
  });
}

function LayerMesh({ descriptor }: { descriptor: MeshDescriptor }) {
  const geometry = useMemo(() => buildLayerGeometry(descriptor), [descriptor]);

  // Dispose the geometry when it is replaced or unmounted to avoid GPU leaks.
  useEffect(() => () => geometry.dispose(), [geometry]);

  // The shapes are authored in the X/Y plane; rotate -90deg about X so the
  // extrusion axis aligns with the vertical (Y) axis, then lift the layer to
  // its z_height position.
  return (
    <mesh
      geometry={geometry}
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, descriptor.position, 0]}
    >
      <meshStandardMaterial
        color={descriptor.color}
        transparent
        opacity={0.85}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}

// ---------------------------------------------------------------------------
// Rotating scene contents
// ---------------------------------------------------------------------------

function SceneContent({
  descriptors,
  autoRotate,
}: {
  descriptors: MeshDescriptor[];
  autoRotate: boolean;
}) {
  const groupRef = useRef<THREE.Group>(null);

  useFrame((_, delta) => {
    if (autoRotate && groupRef.current) {
      groupRef.current.rotation.y += AUTO_ROTATE_RAD_PER_SEC * delta;
    }
  });

  return (
    <group ref={groupRef}>
      {descriptors.map((descriptor) => (
        <LayerMesh key={descriptor.name} descriptor={descriptor} />
      ))}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Viewer3D
// ---------------------------------------------------------------------------

export function Viewer3D(props: Viewer3DComponentProps) {
  const { meshData, visibleLayers, onLayerToggle } = props;

  const activeMesh: GDSIIMesh | null = meshData ?? null;

  // Internal visibility state used only when the parent does not control it.
  const [internalVisible, setInternalVisible] = useState<
    Record<string, boolean>
  >({});

  // Auto-rotate the layout until the user interacts with OrbitControls.
  const [interacted, setInteracted] = useState(false);

  const controlledVisibility = visibleLayers !== undefined;

  // When a mesh is supplied, initialize internal visibility (used only when the
  // parent does not also control visibility).
  useEffect(() => {
    if (activeMesh) {
      setInternalVisible(allLayersVisible(activeMesh));
    }
  }, [activeMesh]);

  const effectiveVisibility = controlledVisibility
    ? (visibleLayers as Record<string, boolean>)
    : internalVisible;

  const handleToggle = useCallback(
    (layerName: string) => {
      if (onLayerToggle) {
        onLayerToggle(layerName);
      } else {
        setInternalVisible((prev) => ({
          ...prev,
          [layerName]: !(prev[layerName] === true),
        }));
      }
    },
    [onLayerToggle],
  );

  // Compute the descriptors for the visible layers.
  const descriptors = useMemo(() => {
    if (!activeMesh) return [];
    const visible = filterVisibleLayers(activeMesh, effectiveVisibility);
    return toMeshDescriptors({ layers: visible });
  }, [activeMesh, effectiveVisibility]);

  const autoRotate = !interacted;

  const handleInteractionStart = useCallback(() => {
    setInteracted(true);
  }, []);

  // ----- Empty state: nothing to render until a mesh is provided ------------
  if (!activeMesh) {
    return (
      <div
        className="viewer3d viewer3d--empty"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: "100%",
          height: "100%",
          boxSizing: "border-box",
          padding: 12,
        }}
      >
        <p
          className="viewer3d__empty-message"
          style={{ margin: 0, color: "#888", fontSize: 14 }}
        >
          No 3D layout loaded
        </p>
      </div>
    );
  }

  const allLayers = activeMesh.layers;

  return (
    <div className="viewer3d" style={viewerStyles.root}>
      {allLayers.length > 0 && (
        <div className="viewer3d__layers" style={viewerStyles.layers}>
          {allLayers.map((layer) => (
            <label key={layer.name} className="viewer3d__layer-toggle">
              <input
                type="checkbox"
                checked={effectiveVisibility[layer.name] !== false}
                onChange={() => handleToggle(layer.name)}
              />
              <span
                className="viewer3d__swatch"
                style={{ backgroundColor: layer.color }}
                aria-hidden="true"
              />
              {layer.name}
            </label>
          ))}
        </div>
      )}

      <div className="viewer3d__canvas" style={viewerStyles.canvasWrap}>
        <Canvas
          camera={{ position: CAMERA_POSITION, fov: 50 }}
          style={{ width: "100%", height: "100%", display: "block" }}
        >
          <ambientLight intensity={0.6} />
          <directionalLight position={[50, 100, 50]} intensity={1} />
          <directionalLight position={[-50, -20, -50]} intensity={0.3} />
          <SceneContent descriptors={descriptors} autoRotate={autoRotate} />
          <OrbitControls
            makeDefault
            enablePan
            enableZoom
            enableRotate
            minDistance={MIN_DISTANCE}
            maxDistance={MAX_DISTANCE}
            onStart={handleInteractionStart}
          />
        </Canvas>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Layout styles
// ---------------------------------------------------------------------------
//
// The viewer fills its parent pane top-to-bottom: the layer toggles are a
// fixed-height header and the Canvas wrapper takes all remaining space
// (flex:1 + minHeight:0 so it can shrink inside the flex column).
const viewerStyles: Record<string, CSSProperties> = {
  root: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    minHeight: 0,
    background: "#1e1e1e",
  },
  layers: {
    flex: "0 0 auto",
    display: "flex",
    flexWrap: "wrap",
    gap: 8,
    padding: "4px 8px",
    background: "#252526",
    borderBottom: "1px solid #333",
    color: "#ccc",
    fontSize: 12,
    maxHeight: 96,
    overflowY: "auto",
  },
  canvasWrap: {
    flex: "1 1 auto",
    minHeight: 0,
    position: "relative",
    width: "100%",
  },
};

export default Viewer3D;
