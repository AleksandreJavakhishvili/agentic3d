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

## Mesh diagnostics

Call `npm run -s x audit_meshes` to inspect indexed assets in a saved scene without changing them. Pass `revision`, an optional `asset` name and optional `offset` and `limit` for pagination. Results count edges with one face, more than two faces and inconsistent winding between two faces. Seams with split vertex indices count as open edges. Open surfaces can be intentional.

When vertex normals are present the report counts corners where the supplied normal points against the geometric face normal, affected triangles and up to eight zero-based triangle indices. Inspect the source winding and normals before changing them. To test generated shading on a smooth surface, omit that asset's normals and compare renders. This is a diagnostic for indexed topology and shading. It cannot establish watertightness or manufacturing suitability.

## Preview and save a shading repair

Use the same `changes.recomputeNormals` map with `audit_meshes`, `render` and `edit`. Each entry is a source asset ID and a crease angle in degrees. A change affects every instance of that asset. The saved project contains ordinary indexed geometry and normals. A reader needs no repair code to load it.

```ts
const { revision } = await studio.call('inspect', {})
const asset = 'wedge'
const changes = { recomputeNormals: { [asset]: 60 } }
const before = await studio.call('audit_meshes', { revision, asset })
const after = await studio.call('audit_meshes', { revision, asset, changes })
const preview = await studio.call('render', { revision, changes, samples: 64 })
// After review, commit against the same revision.
const saved = await studio.call('edit', { base: revision, changes, label: 'Rebuild wedge normals' })
// To undo this edit, call restore with base set to saved.revision and revision set to the original revision.
```

The operation runs after asset replacements, so import and repair can share one atomic edit. At zero degrees each triangle gets independent vertices. At positive angles adjacent faces with consistent winding join across shared manifold edges at or below the threshold. Normals are area weighted in source coordinates. Existing index seams remain split even at 180 degrees. To soften an edge after splitting it, start from the original revision. Position bounds, surface shape and triangle order are preserved. A split exceeding 100,000 vertices fails before commit.

Review the result when winding conflicts or non-manifold edges are present. A shading repair cannot determine the intended outside of a surface or close gaps. New index seams count as boundary edges in subsequent audits. Canceling face normals require a smaller angle or corrected winding.

## Automatic shading checks

For a new import, ask the render tool to check supplied normals before spending time on a high-sample image. The CLI, SDK and MCP share these options.

```sh
npm run -s x audit_meshes '{"planRepairs":true}'
npm run -s x render '{"normalPolicy":"check","width":320,"height":320,"samples":4}'
npm run -s x render '{"normalPolicy":"repair","width":1024,"height":1024,"samples":64}'
```

- The default `preserve` uses the authored shading and skips the extra checks.
- `check` renders the authored shading and returns a `normalPlan`. The plan covers indexed assets in the sampled scene, including unused assets. It skips [subdivided meshes](MODELING.md#loop-subdivision), which regenerate normals on the refined geometry. The audit command limits its plan to the requested page.
- `repair` uses the verified replacements for that render and its gallery snapshot. The saved revision stays unchanged. Both modes consider temporary edits before inspection.

The planner skips absent normals and leaves matching assets alone. For assets with opposing normals, it flags degenerate faces, inconsistent winding or non-manifold edges for manual review. Open edges alone are allowed. It tries 120°, 90°, 60° and 30° in order, accepting the first rebuild with zero opposing corners. Each issue reports the original affected triangle count. Verified candidates report the number of extra vertices from split seams.

Inspect the image before saving. Rebuilding changes shading across the whole asset and can override intentional custom normals. Consistent winding can still point inward. For a preview based directly on a saved revision, pass `normalPlan.changes` to `edit` with that revision as `base`. If the preview included temporary asset imports, include those same assets in the edit. The returned patch contains only the verified crease angles. Review any remaining issues separately.

## Closing open mesh boundaries

Request `audit_meshes` with `boundaries:true` to trace loops. Each mesh reports a count and the first 64 loops, with edge counts and a representative zero-based vertex ID. Inspect source geometry before editing. An open boundary can be an intentional rim or a split shading seam. Leave those open.

For a missing face, set `changes.capBoundaries` to a map of asset IDs to arrays of vertex IDs, one vertex on each loop you intend to close. For example, the [fourth Pip study](../benchmarks/pip/README.md#round-four) uses the following calls in an isolated workspace with its original scene loaded.

```sh
npm run -s x audit_meshes '{"asset":"coin","boundaries":true}'
npm run -s x audit_meshes '{"asset":"coin","boundaries":true,"changes":{"capBoundaries":{"coin":[0,2016]}}}'
npm run -s x render '{"changes":{"capBoundaries":{"coin":[0,2016]}}}'
```

These are read-only previews. To save, pass the same changes to `edit` with the inspected base revision and a label. The patch affects every instance of the asset. Pin the revision if indices may change. After replacing any supplied assets, the engine adds one center vertex per selected loop and fills it with a reverse-wound fan. Existing vertex IDs remain stable. The patch drops supplied normals on the repaired mesh. Optionally include `recomputeNormals` in the same patch to regenerate them with a specified crease angle. Subdivision then uses the updated source.

Choose up to 64 simple, planar, strictly convex loops per mesh, each with at most 512 edges. The command refuses branching rims, inconsistent winding, non-manifold edges, duplicate selections, and caps that fold back onto adjacent flat faces. It does not check all possible intersections or recognize nested holes. Always inspect the result.
