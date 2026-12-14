# Procedural solids

Define a solid once in `scene.shapes`. Each part with `"shape": "procedural"` selects a definition by its `asset` name. Parts can share the mesh while using different materials, dimensions and poses. See [Persimmon, tea for two](../examples/modeling.json) for a complete assembly.

```json
{
  "shapes": {
    "cup": {
      "kind": "lathe",
      "profile": [
        [0, 0],
        [26, 0],
        [40, 50],
        [36, 50],
        [23, 5],
        [0, 5]
      ]
    }
  },
  "parts": {
    "espresso": {
      "shape": "procedural",
      "asset": "cup",
      "material": "clay",
      "dimensions": [80, 80, 50],
      "position": [0, 0, 25]
    }
  }
}
```

The snippet assumes a material named `clay`. The cup stands on Z = 0. The generator centers the mesh on its bounding box and maps each axis to −0.5 through +0.5. Part dimensions set full XYZ extents in millimetres before rotation. Use dimensions proportional to the original bounds to preserve circular sections and bevel angles. Unequal scaling can turn circles into ellipses. The original coordinate offset is discarded.

## Shape definitions

| kind         | Required fields                            | Optional fields and defaults                        |
| ------------ | ------------------------------------------ | --------------------------------------------------- |
| `blend`      | `strokes` of 1–32 tapered capsules         | `smooth` 0, `resolution` 48 (12–96)                 |
| `lathe`      | `profile` of 2–128 [radius, Z] pairs       | `segments` 96 (8–256)                               |
| `extrude`    | `polygon` of 3–128 [X, Y] pairs            | `depth` 1, `bevel` 0                                |
| `sweep`      | `path` of 2–128 [X, Y, Z] points, `radius` | `segments` 32 (6–96)                                |
| `roundedBox` | none                                       | `size` [1, 1, 1], `radius` 0.1, `segments` 5 (1–16) |

**Lathe** revolves a continuous outline around Z through one full turn. The ends connect horizontally to the axis automatically. Only the ends may have zero radius. For a vessel, follow the exterior up to the lip and return along the interior to the floor. Include both wall thickness and base thickness.

**Extrude** fills a simple XY polygon and extends it along Z. Concave outlines work. A positive bevel cuts a 45° chamfer into both caps in source coordinates. Keep it below half the depth and small enough for every inset edge to survive. The optional `holes` array cuts up to 32 through openings. Each loop takes 3–128 XY pairs, with a total limit of 1,024 points including the outer polygon. Openings must stay strictly inside the perimeter and clear of each other, including after the bevel expands them. Nested holes are invalid. Set `creaseAngle` in degrees from 0 to 180 to split shading at sharp edges before scaling. Omitting it keeps the original smooth shading.

For a mounting plate, use this shape with part dimensions `[10, 6, 2]` in millimetres.

```json
{
  "kind": "extrude",
  "polygon": [[0,0],[10,0],[10,6],[0,6]],
  "holes": [
    [[2,2],[4,2],[4,4],[2,4]],
    [[6,2],[8,2],[8,4],[6,4]]
  ],
  "depth": 2,
  "bevel": 0.25,
  "creaseAngle": 30
}
```

The [openwork pendant](../examples/openwork.json) uses 21 openings in one beveled plate. Run `npm run -s open -- examples/openwork.json` to inspect it. The [STEP writer](CAD.md) preserves each extrusion as a solid with planar faces.

For either outline, use either winding, omit repeated closing points and remove redundant collinear vertices. Outlines must have positive area in magnitude and cannot cross or touch themselves.

**Sweep** builds a solid circular tube with flat end caps. The path is an open polyline. Each bend joins the neighboring spans on a miter plane. Add points to follow a curve. Tight reversals, repeated points and overlapping joints fail validation. Clearance checks conservatively reject nonadjacent spans when a separating plane cannot be established. Reduce the radius or separate the spans.

**Rounded box** uses the three source side lengths and a common fillet radius strictly below half the shortest side. For a 2 mm fillet on a 90 × 55 × 8 mm part, set both `size` and `dimensions` to [90, 55, 8] and set `radius` to 2.

All coordinates lie within ±10,000. Profile radii are nonnegative. Depth, box side lengths and tube and fillet radii range from 0.001 to 10,000. Segments are integers. Consecutive outline or path points must be at least 0.0001 apart. Very small features relative to the bounds can collapse at float32 precision and fail mesh generation.

## Smooth unions

Use `blend` to form a continuous skin around branching strokes. The [sea fan](../examples/coral.json) uses 32 strokes for one coral mesh. Load it in an isolated workspace with the following commands.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/coral.json >/dev/null
npm run -s x render '{"width":1200,"height":1200,"samples":96,"toneMapping":"filmic","denoise":true}'
npm run -s x export
```

This smaller definition creates a forked joint. Put it in `shapes` and reference its name as a procedural part's `asset`.

```json
{
  "kind": "blend",
  "smooth": 1,
  "resolution": 40,
  "strokes": [
    {"start":[0,0,-3], "end":[0,0,0], "radius":1.6, "endRadius":1.25},
    {"start":[0,0,-1], "end":[-3,0,3], "radius":1, "endRadius":0.7},
    {"start":[0,0,-1], "end":[3,0,3], "radius":1, "endRadius":0.7}
  ]
}
```

Each stroke sweeps a sphere along a line in source coordinates. Its radius interpolates from `radius` to `endRadius`, which defaults to the starting radius. A zero-length stroke gives a sphere. If one endpoint sphere contains the other, the larger sphere determines the stroke. Overlap strokes at joints. Separated strokes can produce disconnected surfaces. One part shares one material and transform, so keep movable joints in separate parts.

The engine combines distances in array order. Zero smoothing keeps the ordinary union. Increasing `smooth` rounds intersections and can bridge small gaps. Order matters where several blends overlap. The maximum is one quarter of the longest source extent including endpoint radii. The engine samples this extent in `resolution` cells. Each endpoint radius must span at least 1.5 cells. Higher resolution preserves finer features and increases evaluation time and memory.

Surface nets extract an indexed mesh with normals from the distance gradient. Ambiguous grid faces can close gaps below the cell size. Check clearances after tessellation, especially for print models. STEP uses faceted surfaces here. GLB exports triangles and scene JSON retains the editable strokes.

## Verification

Run `node_modules/.bin/tsx --test tests/modeling.test.ts`. Tests check indexed edge pairing, winding, volume, normalized bounds, normals, validation and mesh reuse in the example.
