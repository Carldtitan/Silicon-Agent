import { describe, expect, it } from "vitest";

import type { GDSIIMesh } from "../../types";
import {
  allLayersVisible,
  filterVisibleLayers,
  toMeshDescriptors,
  validateGDSIIMesh,
} from "../../components/gdsiiMesh";

const square = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
];

function makeMesh(): GDSIIMesh {
  return {
    layers: [
      { name: "silicon", color: "#8B7355", z_height: 0, thickness: 0.5, polygons: [square] },
      { name: "metal1", color: "#4A90D9", z_height: 0.5, thickness: 0.2, polygons: [square] },
      { name: "metal2", color: "#D94A4A", z_height: 0.8, thickness: 0.2, polygons: [square] },
      { name: "vias", color: "#F5A623", z_height: 0.6, thickness: 0.1, polygons: [square] },
    ],
  };
}

describe("filterVisibleLayers", () => {
  it("returns only layers whose visibility is true", () => {
    const mesh = makeMesh();
    const visible = filterVisibleLayers(mesh, {
      silicon: true,
      metal1: false,
      metal2: true,
      vias: false,
    });
    expect(visible.map((l) => l.name)).toEqual(["silicon", "metal2"]);
  });

  it("treats absent and false names as hidden", () => {
    const mesh = makeMesh();
    expect(filterVisibleLayers(mesh, {})).toEqual([]);
  });

  it("returns all layers when allLayersVisible map is used", () => {
    const mesh = makeMesh();
    expect(filterVisibleLayers(mesh, allLayersVisible(mesh))).toHaveLength(4);
  });
});

describe("toMeshDescriptors", () => {
  it("produces exactly one descriptor per layer with correct mapping", () => {
    const mesh = makeMesh();
    const descriptors = toMeshDescriptors(mesh);
    expect(descriptors).toHaveLength(mesh.layers.length);
    descriptors.forEach((d, i) => {
      expect(d.name).toBe(mesh.layers[i].name);
      expect(d.position).toBe(mesh.layers[i].z_height);
      expect(d.depth).toBe(mesh.layers[i].thickness);
      expect(d.color).toBe(mesh.layers[i].color);
    });
  });
});

describe("validateGDSIIMesh", () => {
  it("accepts a well-formed mesh", () => {
    expect(validateGDSIIMesh(makeMesh())).toEqual({ valid: true });
  });

  it("rejects a non-object root", () => {
    const result = validateGDSIIMesh(null);
    expect(result.valid).toBe(false);
  });

  it("rejects a missing layers array", () => {
    const result = validateGDSIIMesh({});
    expect(result).toMatchObject({ valid: false, field: "layers" });
  });

  it.each(["name", "color", "z_height", "thickness", "polygons"] as const)(
    "rejects a layer missing the %s field",
    (missing) => {
      const layer: Record<string, unknown> = {
        name: "metal1",
        color: "#4A90D9",
        z_height: 0.5,
        thickness: 0.2,
        polygons: [square],
      };
      delete layer[missing];
      const result = validateGDSIIMesh({ layers: [layer] });
      expect(result).toMatchObject({ valid: false, field: `layers[0].${missing}` });
    },
  );

  it("rejects a polygon with fewer than 3 vertices", () => {
    const result = validateGDSIIMesh({
      layers: [
        {
          name: "metal1",
          color: "#4A90D9",
          z_height: 0.5,
          thickness: 0.2,
          polygons: [[[0, 0], [1, 1]]],
        },
      ],
    });
    expect(result).toMatchObject({ valid: false, field: "layers[0].polygons[0]" });
  });

  it("rejects thickness below 0.01", () => {
    const result = validateGDSIIMesh({
      layers: [
        {
          name: "metal1",
          color: "#4A90D9",
          z_height: 0.5,
          thickness: 0.005,
          polygons: [square],
        },
      ],
    });
    expect(result).toMatchObject({ valid: false, field: "layers[0].thickness" });
  });

  it("rejects a malformed hex color", () => {
    const result = validateGDSIIMesh({
      layers: [
        {
          name: "metal1",
          color: "blue",
          z_height: 0.5,
          thickness: 0.2,
          polygons: [square],
        },
      ],
    });
    expect(result).toMatchObject({ valid: false, field: "layers[0].color" });
  });
});
