// Feature: silicon-agent, Property 3: GDSII mesh generation produces one mesh
// per layer — For any valid GDSII_Mesh JSON containing N layers, the 3D
// renderer SHALL produce exactly N mesh objects, where each mesh is positioned
// at its layer's specified z_height, extruded to its layer's thickness, and
// colored with its layer's color.
//
// Validates: Requirements 3.1, 20.2
//
// This exercises the pure helper `toMeshDescriptors(mesh)` which maps a mesh's
// N layers to exactly N renderer-agnostic MeshDescriptors. The React Three
// Fiber component renders one <ExtrudeGeometry> mesh per descriptor, so this
// helper is the testable core of "one mesh per layer".

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { toMeshDescriptors } from "../../components/gdsiiMesh";
import type { GDSIIMesh, Layer } from "../../types";

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** A 6-digit hex color string, e.g. "#1a2b3c". */
const hexColorArb = fc
  .integer({ min: 0, max: 0xffffff })
  .map((n) => `#${n.toString(16).padStart(6, "0")}`);

/** A single [x, y] vertex of finite numbers. */
const vertexArb = fc.tuple(
  fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
  fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
);

/** A polygon: at least 3 vertices. */
const polygonArb = fc.array(vertexArb, { minLength: 3, maxLength: 6 }).map(
  (vs) => vs.map(([x, y]) => [x, y]),
);

/** A valid layer with all required fields. */
const layerArb: fc.Arbitrary<Layer> = fc.record({
  name: fc.string({ minLength: 1, maxLength: 64 }),
  color: hexColorArb,
  z_height: fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true }),
  thickness: fc.double({ min: 0.01, max: 50, noNaN: true, noDefaultInfinity: true }),
  polygons: fc.array(polygonArb, { minLength: 0, maxLength: 4 }),
});

/** A valid mesh with N layers, N drawn from 0..several. */
const meshArb: fc.Arbitrary<GDSIIMesh> = fc
  .array(layerArb, { minLength: 0, maxLength: 8 })
  .map((layers) => ({ layers }));

// ---------------------------------------------------------------------------
// Property 3
// ---------------------------------------------------------------------------

describe("Property 3: GDSII mesh generation produces one mesh per layer", () => {
  // Validates: Requirements 3.1, 20.2
  //
  // For any valid mesh with N layers, toMeshDescriptors produces exactly N
  // descriptors, one per layer in order, each carrying its layer's z_height as
  // position, thickness as depth, color, and name.
  it("produces exactly one descriptor per layer with correct position/depth/color/name", () => {
    fc.assert(
      fc.property(meshArb, (mesh) => {
        const descriptors = toMeshDescriptors(mesh);

        // Exactly N descriptors for N layers.
        expect(descriptors).toHaveLength(mesh.layers.length);

        // One descriptor per layer, in order, with the mapped fields.
        for (let i = 0; i < mesh.layers.length; i++) {
          const layer = mesh.layers[i];
          const d = descriptors[i];
          expect(d.name).toBe(layer.name);
          expect(d.position).toBe(layer.z_height);
          expect(d.depth).toBe(layer.thickness);
          expect(d.color).toBe(layer.color);
          expect(d.polygons).toBe(layer.polygons);
        }
      }),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 3.1 — the empty mesh produces zero descriptors.
  it("produces zero descriptors for a mesh with no layers", () => {
    expect(toMeshDescriptors({ layers: [] })).toEqual([]);
  });
});
