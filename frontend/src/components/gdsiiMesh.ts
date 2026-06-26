// Pure, framework-agnostic helpers for working with pre-computed GDSII mesh data.
//
// These functions contain the testable core logic behind the 3D viewer and are
// intentionally free of any React / Three.js dependencies so they can be
// exercised directly by unit and property tests.
//
//   - filterVisibleLayers  -> backs Property 4 (layer visibility filter)
//   - toMeshDescriptors    -> backs Property 3 (one mesh descriptor per layer)
//   - validateGDSIIMesh    -> backs Property 22 (GDSII mesh schema validation)
//
// See requirements 3.1, 3.4, 20.1, 20.2, 20.3.

import type { GDSIIMesh, Layer } from "../types";

// ---------------------------------------------------------------------------
// Schema constants (Requirement 20.1)
// ---------------------------------------------------------------------------

/** Maximum allowed length of a layer name. */
export const MAX_NAME_LENGTH = 64;
/** Minimum extrusion depth for a layer, in micrometers. */
export const MIN_THICKNESS = 0.01;
/** Minimum number of vertices required to form a polygon. */
export const MIN_POLYGON_VERTICES = 3;
/** Maximum number of polygons permitted per layer. */
export const MAX_POLYGONS_PER_LAYER = 10000;

/** Hex color: a '#' followed by exactly 6 hexadecimal digits. */
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

// ---------------------------------------------------------------------------
// Layer visibility filtering (Property 4 / Requirement 3.4)
// ---------------------------------------------------------------------------

/**
 * Return the subset of a mesh's layers that should be rendered, given a
 * visibility configuration mapping layer name -> boolean.
 *
 * A layer is rendered if and only if its name maps to `true` in
 * `visibleLayers`. Names that are absent are treated as not visible by this
 * pure helper; callers that want "all visible by default" should pre-populate
 * the visibility map with `true` for every layer name.
 *
 * Backs Property 4: the result contains exactly the layers whose visibility is
 * set to true.
 */
export function filterVisibleLayers(
  mesh: GDSIIMesh,
  visibleLayers: Record<string, boolean>,
): Layer[] {
  return mesh.layers.filter((layer) => visibleLayers[layer.name] === true);
}

/**
 * Build a visibility map with every layer in the mesh set to `true`.
 * Useful for the "all layers visible by default on initial load" behavior.
 */
export function allLayersVisible(mesh: GDSIIMesh): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const layer of mesh.layers) {
    map[layer.name] = true;
  }
  return map;
}

// ---------------------------------------------------------------------------
// Mesh descriptor generation (Property 3 / Requirements 3.1, 20.2)
// ---------------------------------------------------------------------------

/**
 * A renderer-agnostic description of a single extruded layer mesh. Each
 * descriptor corresponds to exactly one GDSII layer.
 */
export interface MeshDescriptor {
  /** Source layer name (used as the React key and for visibility). */
  name: string;
  /** Vertical position of the layer on the extrusion axis (= z_height). */
  position: number;
  /** Extrusion depth of the mesh (= thickness). */
  depth: number;
  /** Render color (= layer color). */
  color: string;
  /** Polygon outlines making up the layer footprint. */
  polygons: number[][][];
}

/**
 * Map a GDSII mesh's N layers to exactly N mesh descriptors. Each descriptor
 * is positioned at its layer's `z_height`, extruded to its layer's
 * `thickness`, and colored with its layer's `color`.
 *
 * Backs Property 3: produces one descriptor per layer with the correct
 * position, depth, and color.
 */
export function toMeshDescriptors(mesh: GDSIIMesh): MeshDescriptor[] {
  return mesh.layers.map((layer) => ({
    name: layer.name,
    position: layer.z_height,
    depth: layer.thickness,
    color: layer.color,
    polygons: layer.polygons,
  }));
}

// ---------------------------------------------------------------------------
// Schema validation (Property 22 / Requirements 20.1, 20.3)
// ---------------------------------------------------------------------------

/** Successful validation result. */
export interface ValidationOk {
  valid: true;
}

/** Failed validation result, naming the offending field. */
export interface ValidationError {
  valid: false;
  /** Dotted path to the invalid field, e.g. "layers[2].thickness". */
  field: string;
  /** Human-readable description of why the field is invalid. */
  message: string;
}

export type ValidationResult = ValidationOk | ValidationError;

function fail(field: string, message: string): ValidationError {
  return { valid: false, field, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Validate that an arbitrary object conforms to the GDSII_Mesh schema.
 *
 * Rejects (Requirement 20.1 / 20.3):
 *   - a non-object root or a missing/invalid `layers` array
 *   - any layer missing a required field (name, color, z_height, thickness,
 *     polygons) or with a field of the wrong type
 *   - a name longer than 64 characters or a color that is not a 6-digit hex
 *   - a polygon with fewer than 3 vertices, or more than 10,000 polygons
 *   - a thickness below 0.01
 *
 * On failure, reports which field is invalid. On success, returns
 * `{ valid: true }`.
 *
 * Backs Property 22.
 */
export function validateGDSIIMesh(obj: unknown): ValidationResult {
  if (!isRecord(obj)) {
    return fail("root", "GDSII mesh must be a JSON object");
  }

  const layers = obj.layers;
  if (!Array.isArray(layers)) {
    return fail("layers", "missing or invalid 'layers' array");
  }

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const base = `layers[${i}]`;

    if (!isRecord(layer)) {
      return fail(base, "layer must be an object");
    }

    // name -----------------------------------------------------------------
    if (!("name" in layer)) {
      return fail(`${base}.name`, "missing required field 'name'");
    }
    if (typeof layer.name !== "string") {
      return fail(`${base}.name`, "'name' must be a string");
    }
    if (layer.name.length === 0 || layer.name.length > MAX_NAME_LENGTH) {
      return fail(
        `${base}.name`,
        `'name' must be between 1 and ${MAX_NAME_LENGTH} characters`,
      );
    }

    // color ----------------------------------------------------------------
    if (!("color" in layer)) {
      return fail(`${base}.color`, "missing required field 'color'");
    }
    if (typeof layer.color !== "string" || !HEX_COLOR_RE.test(layer.color)) {
      return fail(
        `${base}.color`,
        "'color' must be a 6-digit hex string prefixed with '#'",
      );
    }

    // z_height -------------------------------------------------------------
    if (!("z_height" in layer)) {
      return fail(`${base}.z_height`, "missing required field 'z_height'");
    }
    if (!isFiniteNumber(layer.z_height)) {
      return fail(`${base}.z_height`, "'z_height' must be a finite number");
    }

    // thickness ------------------------------------------------------------
    if (!("thickness" in layer)) {
      return fail(`${base}.thickness`, "missing required field 'thickness'");
    }
    if (!isFiniteNumber(layer.thickness)) {
      return fail(`${base}.thickness`, "'thickness' must be a finite number");
    }
    if (layer.thickness < MIN_THICKNESS) {
      return fail(
        `${base}.thickness`,
        `'thickness' must be at least ${MIN_THICKNESS}`,
      );
    }

    // polygons -------------------------------------------------------------
    if (!("polygons" in layer)) {
      return fail(`${base}.polygons`, "missing required field 'polygons'");
    }
    if (!Array.isArray(layer.polygons)) {
      return fail(`${base}.polygons`, "'polygons' must be an array");
    }
    if (layer.polygons.length > MAX_POLYGONS_PER_LAYER) {
      return fail(
        `${base}.polygons`,
        `a layer may contain at most ${MAX_POLYGONS_PER_LAYER} polygons`,
      );
    }

    for (let p = 0; p < layer.polygons.length; p++) {
      const polygon = layer.polygons[p];
      const polyField = `${base}.polygons[${p}]`;
      if (!Array.isArray(polygon)) {
        return fail(polyField, "polygon must be an array of [x, y] pairs");
      }
      if (polygon.length < MIN_POLYGON_VERTICES) {
        return fail(
          polyField,
          `polygon must have at least ${MIN_POLYGON_VERTICES} vertices`,
        );
      }
      for (let v = 0; v < polygon.length; v++) {
        const vertex = polygon[v];
        if (
          !Array.isArray(vertex) ||
          vertex.length !== 2 ||
          !isFiniteNumber(vertex[0]) ||
          !isFiniteNumber(vertex[1])
        ) {
          return fail(
            `${polyField}[${v}]`,
            "vertex must be a pair of finite numbers [x, y]",
          );
        }
      }
    }
  }

  return { valid: true };
}
