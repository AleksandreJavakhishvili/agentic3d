# Portable static meshes

[The twin wedges scene](../examples/mesh.json) stores one mesh in `assets.wedge`. Two parts use `"shape": "mesh"` and `"asset": "wedge"` with independent materials, dimensions and transforms. The scene contains all geometry needed to rebuild the parts.

## Importing OBJ text

Pass the contents of an OBJ to `importOBJ`. Assign its return value directly to a named entry in the scene's `assets` record.

```ts
import { importOBJ } from './src/assets.js'

const panel = importOBJ(`
v 0 0 0
v 2 0 0
v 2 1 0
v 0 1 0
f 1 2 3 4
`)
```

The importer reads only the supplied string. It never opens paths, follows material references or fetches URLs. It combines groups and objects, ignores comments, smoothing groups and material directives, and rejects unsupported records. Author materials on parts. Use Z-up coordinates. There is no axis conversion.

- Supply three components per `v` or `vn` and one to three per `vt`. Texture coordinates are validated and discarded.
- Faces accept `v`, `v/vt`, `v//vn` and `v/vt/vn` references. Positive indices start at one. Negative indices count backwards from the records defined so far.
- Supply normals on every corner or omit them throughout. Distinct normal references split shared vertices. Unreferenced vertices are dropped.
- Use triangles or strictly convex planar polygons with 3–256 corners. A triangle fan preserves winding. Triangulate concave faces and remove redundant collinear corners before import.
- Input is limited to 8 million UTF-16 code units, 16,384 per trimmed record excluding comments, and 100,000 records each for positions, normals and texture coordinates.

## Inline geometry

`assetSchema.parse(value)` validates a strict object with flat numeric arrays.

| Field | Contents |
| --- | --- |
| `positions` | 3–100,000 XYZ vertices in source coordinates |
| `indices` | 1–200,000 triangles of zero-based integer vertex indices |
| `normals` | Optional nonzero XYZ vector per vertex |

Components must be finite with magnitude at most 10¹². Triangles must have nonzero area at the normalized float32 precision used for export.

`assetGeometry` centers the bounding box of all stored positions at the origin and maps each nonconstant axis to −0.5 through +0.5. A constant axis stays at zero, so a planar panel has no thickness. It transforms supplied normals by the inverse transpose and normalizes them. Missing normals stay omitted.

Part `dimensions` specify full local XYZ extents in millimetres before rotation. To preserve proportions, choose dimensions proportional to the source bounding box. For the panel above, `[20, 10, 1]` produces a flat 20 × 10 mm rectangle.
