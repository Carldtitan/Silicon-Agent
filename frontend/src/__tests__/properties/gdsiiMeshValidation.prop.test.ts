// Feature: silicon-agent, Property 22: For any JSON object presented as a
// GDSII_Mesh: if any required field (name, color, z_height, thickness,
// polygons) is missing from any layer, or if a polygon has fewer than 3
// vertices, or if thickness < 0.01, the parser SHALL reject the object and
// report which field is invalid. If all fields are present and valid, the
// parser SHALL accept the object.
//
// Validates: Requirements 20.1, 20.3
//
// This file exercises validateGDSIIMesh in frontend/src/components/gdsiiMesh.ts
// across three dimensions:
//   1. Arbitrary VALID meshes are accepted (valid: true).
//   2. A valid mesh mutated to break exactly one rule is rejected, and the
//      reported `field` points at the offending location.
//   3. An independent re-implementation of the schema rules (the oracle) agrees
//      with validateGDSIIMesh on the accept/reject verdict for arbitrary input.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  validateGDSIIMesh,
  MAX_NAME_LENGTH,
  MIN_THICKNESS,
  MIN_POLYGON_VERTICES,
  MAX_POLYGONS_PER_LAYER,
} from "../../components/gdsiiMesh";

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

// ---------------------------------------------------------------------------
// Independent oracle: a from-scratch re-implementation of the schema rules.
// Returns true iff the object is a structurally valid GDSII_Mesh. It is written
// independently of validateGDSIIMesh so it can serve as a cross-check.
// ---------------------------------------------------------------------------
function isValidMeshOracle(obj: unknown): boolean {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return false;
  const layers = (obj as Record<string, unknown>).layers;
  if (!Array.isArray(layers)) return false;

  for (const layer of layers) {
    if (typeof layer !== "object" || layer === null || Array.isArray(layer)) {
      return false;
    }
    const l = layer as Record<string, unknown>;

    // name
    if (typeof l.name !== "string") return false;
    if (l.name.length < 1 || l.name.length > MAX_NAME_LENGTH) return false;

    // color
    if (typeof l.color !== "string" || !HEX_COLOR_RE.test(l.color)) return false;

    // z_height
    if (typeof l.z_height !== "number" || !Number.isFinite(l.z_height)) return false;

    // thickness
    if (typeof l.thickness !== "number" || !Number.isFinite(l.thickness)) return false;
    if (l.thickness < MIN_THICKNESS) return false;

    // polygons
    if (!Array.isArray(l.polygons)) return false;
    if (l.polygons.length > MAX_POLYGONS_PER_LAYER) return false;
    for (const polygon of l.polygons) {
      if (!Array.isArray(polygon)) return false;
      if (polygon.length < MIN_POLYGON_VERTICES) return false;
      for (const vertex of polygon) {
        if (!Array.isArray(vertex) || vertex.length !== 2) return false;
        if (typeof vertex[0] !== "number" || !Number.isFinite(vertex[0])) return false;
        if (typeof vertex[1] !== "number" || !Number.isFinite(vertex[1])) return false;
      }
    }
  }

  return true;
}

// ---------------------------------------------------------------------------
// Generators for VALID building blocks.
// ---------------------------------------------------------------------------

const finiteNumber = fc.double({ noNaN: true, noDefaultInfinity: true, min: -1e6, max: 1e6 });

const validName = fc
  .string({ minLength: 1, maxLength: MAX_NAME_LENGTH })
  .filter((s) => s.length >= 1 && s.length <= MAX_NAME_LENGTH);

const validColor = fc
  .tuple(...Array.from({ length: 6 }, () => fc.integer({ min: 0, max: 15 })))
  .map((digits) => "#" + digits.map((d) => d.toString(16)).join(""));

const validVertex = fc.tuple(finiteNumber, finiteNumber).map(([x, y]) => [x, y]);

const validPolygon = fc.array(validVertex, { minLength: MIN_POLYGON_VERTICES, maxLength: 8 });

const validLayer = fc.record({
  name: validName,
  color: validColor,
  z_height: finiteNumber,
  // thickness must be >= MIN_THICKNESS (0.01).
  thickness: fc.double({ noNaN: true, noDefaultInfinity: true, min: MIN_THICKNESS, max: 1000 }),
  polygons: fc.array(validPolygon, { minLength: 0, maxLength: 5 }),
});

const validMesh = fc.record({
  layers: fc.array(validLayer, { minLength: 0, maxLength: 5 }),
});

// ---------------------------------------------------------------------------
// Property A: arbitrary valid meshes are accepted.
// ---------------------------------------------------------------------------
describe("Property 22: GDSII mesh schema validation", () => {
  // Validates: Requirements 20.1, 20.3
  it("accepts arbitrary well-formed meshes", () => {
    fc.assert(
      fc.property(validMesh, (mesh) => {
        const result = validateGDSIIMesh(mesh);
        expect(result).toEqual({ valid: true });
        // The independent oracle must agree.
        expect(isValidMeshOracle(mesh)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  // -------------------------------------------------------------------------
  // Property B: drop a required field from a layer -> rejected at that field.
  // -------------------------------------------------------------------------
  // Validates: Requirements 20.1, 20.3
  it("rejects a mesh with any required layer field missing, naming that field", () => {
    const requiredFields = ["name", "color", "z_height", "thickness", "polygons"] as const;
    fc.assert(
      fc.property(
        // A non-empty mesh, an index to target, and which field to drop.
        fc.array(validLayer, { minLength: 1, maxLength: 5 }),
        fc.nat(),
        fc.constantFrom(...requiredFields),
        (layers, rawIndex, fieldToDrop) => {
          const index = rawIndex % layers.length;
          const mutated = layers.map((l, i) => {
            if (i !== index) return l;
            const copy: Record<string, unknown> = { ...l };
            delete copy[fieldToDrop];
            return copy;
          });
          const result = validateGDSIIMesh({ layers: mutated });
          expect(result.valid).toBe(false);
          if (!result.valid) {
            // The earliest invalid layer is <= index; the field name component
            // must be the dropped field for the first failing layer. Because all
            // other layers are valid, the failure occurs precisely at `index`.
            expect(result.field).toBe(`layers[${index}].${fieldToDrop}`);
          }
          expect(isValidMeshOracle({ layers: mutated })).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  // -------------------------------------------------------------------------
  // Property C: thickness below MIN_THICKNESS -> rejected at thickness.
  // -------------------------------------------------------------------------
  // Validates: Requirements 20.1, 20.3
  it("rejects a layer whose thickness is below the minimum", () => {
    fc.assert(
      fc.property(
        fc.array(validLayer, { minLength: 1, maxLength: 5 }),
        fc.nat(),
        // Strictly below MIN_THICKNESS, including negatives and zero.
        fc.double({ noNaN: true, noDefaultInfinity: true, min: -100, max: MIN_THICKNESS }).filter(
          (t) => t < MIN_THICKNESS,
        ),
        (layers, rawIndex, badThickness) => {
          const index = rawIndex % layers.length;
          const mutated = layers.map((l, i) =>
            i === index ? { ...l, thickness: badThickness } : l,
          );
          const result = validateGDSIIMesh({ layers: mutated });
          expect(result.valid).toBe(false);
          if (!result.valid) {
            expect(result.field).toBe(`layers[${index}].thickness`);
          }
          expect(isValidMeshOracle({ layers: mutated })).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  // -------------------------------------------------------------------------
  // Property D: a polygon with fewer than 3 vertices -> rejected at polygon.
  // -------------------------------------------------------------------------
  // Validates: Requirements 20.1, 20.3
  it("rejects a layer containing a polygon with fewer than 3 vertices", () => {
    const shortPolygon = fc.array(validVertex, { minLength: 0, maxLength: MIN_POLYGON_VERTICES - 1 });
    fc.assert(
      fc.property(
        fc.array(validLayer, { minLength: 1, maxLength: 5 }),
        fc.nat(),
        shortPolygon,
        (layers, rawIndex, badPolygon) => {
          const index = rawIndex % layers.length;
          // Put the degenerate polygon first so its index is deterministic (0).
          const mutated = layers.map((l, i) =>
            i === index
              ? { ...l, polygons: [badPolygon, ...(l.polygons as number[][][])] }
              : l,
          );
          const result = validateGDSIIMesh({ layers: mutated });
          expect(result.valid).toBe(false);
          if (!result.valid) {
            expect(result.field).toBe(`layers[${index}].polygons[0]`);
          }
          expect(isValidMeshOracle({ layers: mutated })).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  // -------------------------------------------------------------------------
  // Property E: wrong-typed required fields -> rejected at that field.
  // -------------------------------------------------------------------------
  // Validates: Requirements 20.1, 20.3
  it("rejects layers with wrong-typed required fields, naming that field", () => {
    // For each field, a generator of values of the WRONG type for it.
    const wrongName = fc.oneof(fc.integer(), fc.boolean(), fc.constant(null));
    const wrongColor = fc.oneof(
      fc.integer(),
      fc.constant("blue"),
      fc.constant("#12345"), // 5 digits
      fc.constant("123456"), // missing '#'
    );
    const wrongNumber = fc.oneof(fc.string(), fc.boolean(), fc.constant(null), fc.constant(NaN));

    const fieldCase = fc.oneof(
      fc.record({ field: fc.constant("name"), value: wrongName }),
      fc.record({ field: fc.constant("color"), value: wrongColor }),
      fc.record({ field: fc.constant("z_height"), value: wrongNumber }),
      fc.record({ field: fc.constant("thickness"), value: wrongNumber }),
      fc.record({ field: fc.constant("polygons"), value: fc.oneof(fc.integer(), fc.string(), fc.constant(null)) }),
    );

    fc.assert(
      fc.property(
        fc.array(validLayer, { minLength: 1, maxLength: 5 }),
        fc.nat(),
        fieldCase,
        (layers, rawIndex, { field, value }) => {
          const index = rawIndex % layers.length;
          const mutated = layers.map((l, i) =>
            i === index ? { ...l, [field]: value } : l,
          );
          const result = validateGDSIIMesh({ layers: mutated });
          expect(result.valid).toBe(false);
          if (!result.valid) {
            expect(result.field).toBe(`layers[${index}].${field}`);
          }
          expect(isValidMeshOracle({ layers: mutated })).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  // -------------------------------------------------------------------------
  // Property F (oracle equivalence): validateGDSIIMesh agrees with the
  // independent oracle on the accept/reject verdict for arbitrary JSON-ish
  // input (valid meshes, mutated meshes, and total garbage all mixed in).
  // -------------------------------------------------------------------------
  // Validates: Requirements 20.1, 20.3
  it("agrees with an independent oracle on accept/reject for arbitrary input", () => {
    // A wild generator: sometimes a valid mesh, sometimes arbitrary JSON, so we
    // cover both the accept and reject paths.
    const arbitraryJson = fc.anything();
    const input = fc.oneof({ weight: 1, arbitrary: validMesh }, { weight: 1, arbitrary: arbitraryJson });

    fc.assert(
      fc.property(input, (obj) => {
        const actual = validateGDSIIMesh(obj).valid;
        const expected = isValidMeshOracle(obj);
        expect(actual).toBe(expected);
      }),
      { numRuns: 300 },
    );
  });
});
