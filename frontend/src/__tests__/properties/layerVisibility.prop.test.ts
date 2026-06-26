// Feature: silicon-agent, Property 4: For any GDSII_Mesh with N layers and any
// boolean visibility configuration (a mapping from layer name to true/false),
// the rendered 3D scene SHALL contain exactly the set of meshes whose
// corresponding layer has visibility set to true.
//
// Validates: Requirements 3.4

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { filterVisibleLayers } from "../../components/gdsiiMesh";
import type { GDSIIMesh, Layer } from "../../types";

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/**
 * Build a minimal but schema-faithful Layer from a unique name. The fields
 * other than `name` are irrelevant to visibility filtering, so they are held
 * to simple valid values.
 */
function layerFromName(name: string): Layer {
  return {
    name,
    color: "#abcdef",
    z_height: 0,
    thickness: 1,
    polygons: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    ],
  };
}

/**
 * Generate a mesh with N layers that have unique names (the visibility map is
 * keyed by name, so duplicate names would be ill-defined). N ranges from 0 to
 * a small bound to keep runs fast while still exercising the empty case.
 */
const meshArb: fc.Arbitrary<GDSIIMesh> = fc
  .uniqueArray(
    fc.string({ minLength: 1, maxLength: 12 }).filter((s) => s.trim().length > 0),
    { minLength: 0, maxLength: 8 },
  )
  .map((names) => ({ layers: names.map(layerFromName) }));

/**
 * Given a mesh, generate a visibility map. Each layer name independently maps
 * to true/false, and we also sprinkle in some extra (unrelated) names to make
 * sure they never influence the result.
 */
function visibilityArbFor(mesh: GDSIIMesh): fc.Arbitrary<Record<string, boolean>> {
  const layerNames = mesh.layers.map((l) => l.name);
  const entriesArb = fc.tuple(
    ...layerNames.map((name) =>
      fc.boolean().map((v) => [name, v] as const),
    ),
  );
  const extraArb = fc.dictionary(
    fc.string({ minLength: 1, maxLength: 12 }),
    fc.boolean(),
  );
  return fc.tuple(entriesArb, extraArb).map(([entries, extra]) => {
    const map: Record<string, boolean> = { ...extra };
    for (const [name, v] of entries) {
      map[name] = v; // layer entries win over any colliding extra keys
    }
    return map;
  });
}

// ---------------------------------------------------------------------------
// Property 4
// ---------------------------------------------------------------------------

describe("Property 4: Layer visibility filter", () => {
  // Validates: Requirements 3.4 — returned set equals {names with visibility===true}.
  it("returns exactly the layers whose name maps to true", () => {
    fc.assert(
      fc.property(
        meshArb.chain((mesh) =>
          visibilityArbFor(mesh).map((visible) => ({ mesh, visible })),
        ),
        ({ mesh, visible }) => {
          const result = filterVisibleLayers(mesh, visible);
          const resultNames = new Set(result.map((l) => l.name));
          const expectedNames = new Set(
            mesh.layers
              .filter((l) => visible[l.name] === true)
              .map((l) => l.name),
          );
          expect(resultNames).toEqual(expectedNames);
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 3.4 — order is preserved relative to mesh.layers.
  it("preserves the relative order of the source layers", () => {
    fc.assert(
      fc.property(
        meshArb.chain((mesh) =>
          visibilityArbFor(mesh).map((visible) => ({ mesh, visible })),
        ),
        ({ mesh, visible }) => {
          const result = filterVisibleLayers(mesh, visible);
          const expectedOrder = mesh.layers
            .filter((l) => visible[l.name] === true)
            .map((l) => l.name);
          expect(result.map((l) => l.name)).toEqual(expectedOrder);
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 3.4 — every returned layer is genuinely visible and
  // every visible source layer is returned (no spurious inclusions/exclusions).
  it("includes a layer iff its visibility is true", () => {
    fc.assert(
      fc.property(
        meshArb.chain((mesh) =>
          visibilityArbFor(mesh).map((visible) => ({ mesh, visible })),
        ),
        ({ mesh, visible }) => {
          const result = filterVisibleLayers(mesh, visible);
          const resultNames = new Set(result.map((l) => l.name));
          for (const layer of mesh.layers) {
            const isVisible = visible[layer.name] === true;
            expect(resultNames.has(layer.name)).toBe(isVisible);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // Edge case: empty visibility map → nothing is visible → returns [].
  it("returns an empty array when the visibility map is empty", () => {
    fc.assert(
      fc.property(meshArb, (mesh) => {
        expect(filterVisibleLayers(mesh, {})).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  // Edge case: all names mapped to true → returns all layers, in order.
  it("returns all layers when every name maps to true", () => {
    fc.assert(
      fc.property(meshArb, (mesh) => {
        const allTrue: Record<string, boolean> = {};
        for (const layer of mesh.layers) allTrue[layer.name] = true;
        const result = filterVisibleLayers(mesh, allTrue);
        expect(result.map((l) => l.name)).toEqual(
          mesh.layers.map((l) => l.name),
        );
      }),
      { numRuns: 100 },
    );
  });

  // Edge case: names absent from the map are treated as not visible.
  it("treats layers absent from the map as not visible", () => {
    fc.assert(
      fc.property(
        meshArb.filter((mesh) => mesh.layers.length > 0),
        (mesh) => {
          // Map only the first layer to true; all others are absent.
          const partial: Record<string, boolean> = {
            [mesh.layers[0].name]: true,
          };
          const result = filterVisibleLayers(mesh, partial);
          expect(result.map((l) => l.name)).toEqual([mesh.layers[0].name]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
