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
| `plate`      | `size` [width, height, thickness], `bores` | `round` false, `segments` 24, `bevel` 0, `minWeb` 0 |
| `sweep`      | `path` of 2–128 [X, Y, Z] points, `radius` | `segments` 32 (6–96)                                |
| `heightfield` | `heights` rectangular grid of fractions | `diagonal` rising, optional `creaseAngle` in degrees |
| `roundedBox` | none                                       | `size` [1, 1, 1], `radius` 0.1, `segments` 5 (1–16) |

**Heightfield** builds a closed terrain tile with a flat underside and vertical walls. Supply 2–128 rows with 2–128 samples per row. Columns run from −X to +X and rows run from −Y to +Y at uniform spacing. Each sample is a fraction from 0.0001 to 1 of the part’s Z dimension above its bottom. The positive minimum keeps the walls from collapsing. Changing the highest sample leaves every other sample in place.

For example, `{"kind":"heightfield","heights":[[0.75,0.25],[0.25,0.75]]}` with dimensions `[60,40,12]` and position `[0,0,6]` puts the bottom at Z = 0. The default `"diagonal":"rising"` joins the two 9 mm corners. Choosing `"falling"` joins the two 3 mm corners instead. Heights interpolate linearly inside each triangle. Use `"creaseAngle":0` for faceted shading. STEP exports the tile as a [checked solid](CAD.md).

The [terraced basin](../examples/terrain.json) uses a fixed box proxy with `"contactSurface":"mesh"`. Request `"surface":"mesh"` on rays to measure the terrain. A downward ray from Z = 30 at the center travels 27 mm to the floor. The sphere has a 2 mm radius and settles with its center at Z ≈ 5 on both backends.

```sh
npm run -s open -- examples/terrain.json
npm run -s x simulate '{"steps":240,"rays":[{"origin":[0,0,30],"direction":[0,0,-1],"maxDistance":40,"surface":"mesh","exclude":["ball"]}]}'
```

**Editing terrain**. Use `height_region` to read just the needed samples. Both coordinates are zero-based. The shape name identifies the shared definition, so the change affects all parts using it. Pass `revision` to read a saved snapshot. The following commands assume a fresh workspace with [the basin](../examples/terrain.json) loaded at revision 2.

```sh
npm run -s x height_region '{"name":"basin","x":2,"y":1,"width":3,"height":3}'
npm run -s x review_edit '{"base":2,"changes":{"heightEdits":{"basin":[{"x":2,"y":1,"width":3,"height":3,"fill":0.5}]}}}'
npm run -s x edit '{"base":2,"label":"Raise plateau","changes":{"heightEdits":{"basin":[{"x":2,"y":1,"width":3,"height":3,"fill":0.5}]}},"select":["/shapes/basin/heights/2/3"]}'
```

This raises the center floor from 3 to 6 mm. At step 240 the sphere rests near Z = 8 mm. To test a change before saving, supply the same `changes` to `height_region`, `simulate` or `render`.

For an uneven patch use `{"x":2,"y":1,"values":[[0.4,0.45],[0.5,0.55]]}` in place of the fill. Each shape accepts 1–128 rectangles in order. Later writes override earlier ones. Invalid heights, ragged rows, rectangles outside the grid, and simultaneous replacement and patching of the same shape reject the whole edit. See [revision review](REVISIONS.md#review-a-patch-before-retrying) for concurrent edits and the [MCP benchmark](../benchmarks/cost/README.md#terrain-region-token-counts) for token measurements.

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

**Sweep** defaults to flat end caps on open paths. Set `"caps": ["flat", "round"]` to round the end, or choose `round` for either or both entries. Each rounded end extends along the outward tangent by the smaller section radius. Its half ellipsoid shares the last ring with the tube. A taper can leave a change of slope at this ring. Part dimensions cover the caps as well as the tube. Compose computes the expanded placement automatically. Closed loops reject rounded caps. Joining sweeps preserves the two outer styles and drops caps at internal seams.

Run `node --import tsx examples/sweep-caps.ts` to compare the same banded handle with flat and rounded ends. The scene and image are written to `../Handle ends/`.

Use a single numeric `radius` for a constant circular section. To vary the width and thickness independently, supply one pair of positive ellipse radii per path point. For a closed loop, repeat the first center at the end and use circular sections with matching start and end radii. The engine shares the closing ring and distributes residual frame twist along the path. Each bend joins the neighboring spans on a miter plane. Add points to follow a curve. Tight reversals, consecutive duplicate points and overlapping joints fail validation. Clearance checks conservatively reject nonadjacent spans when a separating plane cannot be established. Reduce the radius or separate the spans.

For a flattened tip bending down from a horizontal shaft, start with this shape.

```json
{
  "kind": "sweep",
  "path": [[0,0,0],[6,0,0],[12,0,-1],[16,0,-3]],
  "radius": [[2,2],[2,1.8],[2.5,1],[1,0.4]]
}
```

Here the first radius controls Y and the second controls Z at the start. In general the first axis is the normalized cross product of Z and the starting direction. Use X in place of Z when the absolute Z component of the unit direction exceeds 0.9. The second axis is the starting direction crossed with the first axis. Both axes follow the path by the shortest rotation at each bend. Each pair scales the transported axes before the miter cut. A flare crossing the next joint plane fails validation. The final part dimensions scale the whole shape, including its radii.

The [Gesture study](../examples/gesture.json) uses one tapering shape for five curved digits. Each has its own dimensions, placement and rotation. The palm is a second sweep. The joins are overlapping shells and can show seams. Use [mesh fusion](#mesh-fusion) to connect them. For a continuous skin around branches with circular sections, see [smooth unions](#smooth-unions).

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/gesture.json >/dev/null
npm run -s x render '{"width":1024,"height":1024,"samples":256,"denoise":true}'
npm run -s x render '{"width":1024,"height":1024,"samples":256,"denoise":true,"changes":{"camera":{"eye":[195,-98,92]}}}'
```

**Rounded box** uses the three source side lengths and a common fillet radius strictly below half the shortest side. For a 2 mm fillet on a 90 × 55 × 8 mm part, set both `size` and `dimensions` to [90, 55, 8] and set `radius` to 2.

All coordinates lie within ±10,000. Profile radii are nonnegative. Depth, box side lengths and tube and fillet radii range from 0.001 to 10,000. Segments are integers. Consecutive outline or path points must be at least 0.0001 apart. Very small features relative to the bounds can collapse at float32 precision and fail mesh generation.

## Perforated plates

Run `inspect` and substitute the current revision and an existing material. This preview places a 60 × 36 × 6 mm plate on Z = 0 with fifteen 6 mm through holes on a 10 mm grid and a 0.35 mm bevel.

```sh
npm run -s x add_plate '{"base":1,"label":"Grid plate","name":"grid","material":"clay","position":[0,0,3],"size":[60,36,6],"bevel":0.35,"minWeb":3,"bores":[{"diameter":6,"pattern":{"columns":5,"rows":3,"pitch":[10,10]}}]}'
```

Check `passed`, `webLowerBoundMm` and the limiting zero-based `hole` and `neighbor` (another index or `"boundary"`). The conservative web after bevel must be positive and at least `minWeb`. This grid leaves about 3.29 mm. Repeat with `"preview":false` to audit the mesh and save the editable shape and part under the same name. A failed clearance check leaves the revision unchanged.

Each bore group is centered at local XY `at`, default `[0,0]`. Omit `pattern` for one hole. Grids advance along X first, then Y. For a disk use `"round":true` with equal width and height, such as `[60,60,6]`. A bolt circle such as `{"count":6,"pitchDiameter":40,"startDegrees":0}` runs counterclockwise from +X.

In the SDK, pass the geometry options to `plateLayout({ kind: 'plate', ...options })` for a clearance report and, on success, an extrusion profile. After `const model = compose(name)`, register the material with `model.mat` and call `model.plate(material, position, options, rotation)`. Keep part dimensions equal to `size` when editing.

Bore diameters span polygon vertices. Choose 8–128 `segments` in multiples of four. Allow up to 32 holes and 1,024 vertices per layer including the outline. Keep the bevel below half the thickness. STEP preserves the faceted bores and bevels as planar solid faces.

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

## Loop subdivision

Use subdivision to round an indexed triangle mesh while retaining its coarse control vertices for subsequent edits. The [jade tea service](../examples/subdivision.json) uses six control meshes. The handle, cup, spout and other parts stay independently editable.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/subdivision.json >/dev/null
npm run -s x audit_meshes '{"asset":"bow"}'
npm run -s x audit_meshes '{"asset":"bow","evaluated":true}'
npm run -s x render '{"width":1152,"height":864,"samples":64,"toneMapping":"filmic","denoise":true}'
```

The optional scene field `subdivision` maps mesh asset IDs to settings. All parts referencing an asset share the resulting mesh. Start at one level to inspect the form, then increase detail for close-ups. This patch applies two levels to the [twin wedge](../examples/mesh.json) and preserves a triangular ridge around one end.

```json
{
  "subdivision": {
    "wedge": {
      "levels": 2,
      "creases": [[0, 3], [3, 5], [5, 0]]
    }
  }
}
```

Pass the patch as `changes` to `render` for a temporary image or to `edit` with the current base revision and a label. A settings patch replaces the entire entry for that asset. Remove it with `{"subdivision":{"wedge":null}}`. Changing the level always starts from the saved control vertices. When reviewing stale edits, the engine checks both the source asset and its settings because crease indices depend on the mesh.

- `levels` ranges from 1 to 5. Each pass replaces every triangle with four. Each output asset must fit within 100,000 vertices and 200,000 triangles, including any shading splits.
- `creases` takes up to 4,096 pairs of zero-based source vertex indices. Each pair must be an edge. The order of its endpoints is immaterial. The two child edges stay sharp at each level. Two incident sharp edges form a crease curve. Three or more hold a corner in place.
- Open boundaries use the crease curve rule by default. Set `pinBoundary` to true to keep boundary vertices fixed and insert midpoints. Independent index seams stay separate. Join coincident vertices before subdivision if they should share a surface.
- Provide consistently wound triangles with at most two faces per edge and a single connected fan around each vertex. A disconnected fan can occur when two shells touch only at a vertex. Split that vertex into separate indices to preserve the shells.

Smoothing occurs in source coordinates. The engine then fits the refined bounding box to the part dimensions. Subdivision can change clearances and silhouette even at constant overall dimensions. Use explicit creases around mating surfaces. The renderer computes fresh normals for the refined surface, so automatic normal repair skips subdivided inputs. Explicitly recomputing normals on the control mesh can split edges and change the resulting geometry.

`audit_meshes` defaults to the original cage. With `evaluated:true`, the tool reports geometry after subdivision, including shading splits at creases. It accepts temporary settings in `changes`. Normal repair plans apply to the source only.

JSON preserves the control mesh and settings. GLB, STL, faceted STEP and the viewer use the evaluated triangles. This operation does not change the physics collider definition.

## Measure the gap between surfaces

Use `surface_gap` from the CLI, SDK or MCP to check whether a pair of surfaces meet. Select object names from `objects`. For example, with the default Allegra scene loaded, measure adjacent stones.

```sh
npm run -s x surface_gap '{"first":"face-0","second":"face-1"}'
```

The response gives the revision, units, unsigned distance and two closest points in world millimetres. Each point includes its object name and zero-based triangle number in the evaluated mesh. More than one closest pair may exist. In the example, the closest points are about 0.0658 mm apart. Retain the revision when using triangle IDs because a geometry change can reorder triangles.

The engine transforms indexed triangles into world space, skips zero-area faces, and searches pairs of bounding boxes in order of their minimum possible separation. It checks the surviving triangles for face crossings, nearest vertices and edge pairs. This uses the rendered geometry including subdivision, independent of simplified physics colliders. Choose a tolerance appropriate for the scene and tessellation.

**Interpretation** A zero gap includes both contact and intersection. A positive distance can occur when one closed shell lies inside another. This measurement alone cannot prove that solids are separate, check a printable fit or report penetration depth.

The same temporary `changes`, `time`, `freeze` and `replay` options as `render` apply. For a moving assembly sample the desired time, using `freeze:true` to include rigid bodies. For a sandbox replay pass the recording and tick. The tool checks one pose per call.

### Preview a fit

On a static scene, specify `targetGap` in mm to move the first authored part toward the second along the measured shortest segment. The target must be nonnegative and smaller than the measured distance. The tool converts the displacement to the parent's local coordinates and verifies the complete proposed edit by evaluating and measuring again. It rejects references that would move along with the part. Generated objects and prefab placements can be reference surfaces. Only a directly authored part can move.

The result includes `fit.changes` with all temporary input changes and the verified position, and `fit.verified` with the new distance and points. Pass those changes to `render` for review or `edit` with the returned revision as `base` to save. Check other surfaces separately. Descendants move with the part, and the solver does not check obstructions or other pairs.

Run the [lid example](../examples/seat-lid.ts) to compare a raised and seated lid. It attaches the knob to the lid, measures a 1.485 mm gap, and produces an offline review of both poses without committing the fit.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/subdivision.json >/dev/null
node --import tsx examples/seat-lid.ts
```

### Audit gaps during motion

Use `audit_gaps` to test several relationships together. Each pair needs an inclusive `min`, `max` or both in millimetres. For example, find when a falling marble comes within 40 mm of its tray and check that the stop stays attached.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/physics.json >/dev/null
npm run -s x audit_gaps '{"times":[0,0.05,0.08],"pairs":[{"first":"marble","second":"tray","min":40},{"first":"tray","second":"stop","max":0.01}]}'
```

The marble starts 44 mm above the tray. Its first sampled failure occurs at 0.05 s. The stop stays at zero gap. Inspect `results` in input order for failure counts, closest and farthest measurements, and the first failure if any. Each measurement includes the sample, distance and two world points with triangle IDs. Use the returned revision and the same temporary `changes` to investigate a failure with `surface_gap` or `render`.

- For a static assembly omit the schedule to sample time zero. For animation and physics supply strictly increasing `times` in seconds from 0 through 60. One simulation advances through the entire schedule. To reproduce a sample in a still use `time` and `freeze:true`.
- Both `audit_gaps` and `audit_support` accept an optional `maxStep`. It inserts samples between each pair of endpoints, preserving all requested times. Use seconds with `times` and a positive integer number of ticks with `replay`. For physics scenes, use tick-aligned endpoints and a step of at least one tick. The audit distributes whole ticks as evenly as possible. For example, `"times":[0,0.15],"maxStep":0.025` at 120 Hz gives seven samples, three ticks apart. In a replay, `"maxStep":1` visits every tick. Limits apply after insertion, including 600 samples per audit and 66 inputs for a friction proof.
- For sandbox games supply `replay` with `inputs` and increasing `ticks` instead of times. An unknown or hidden object aborts the audit. To reproduce a sample use the same inputs and a single `tick`.
- Requests allow up to 64 pairs, 600 samples and 4,096 pair measurements in total. The audit shares transformed geometry across pairs within each frame. It writes no revisions.

The reported `passed` flag covers only the listed samples. A gap may open or close between them. Use a small positive tolerance for approximate contact. As with `surface_gap`, overlapping surfaces can give zero and nested shells can give positive distances.

### Check clearance after export

Use `audit_glb_gaps` to check a baked animation through the CLI or MCP. The SDK can check the same GLB bytes directly. For example, after running the [Pip benchmark](../benchmarks/pip/README.md#head-turn-and-support-benchmark), check the muzzle against the envelope.

```js
import { readFileSync } from 'node:fs'
import { auditGlbGaps } from './src/sdk.js'
const gaps = {
  continuous: true,
  hz: 96,
  pairs: [{ first: 'muzzle_104', second: 'envelope_44', min: 0.1 }],
}
const result = await auditGlbGaps(readFileSync('../Pip turn/turn.glb'), gaps)
console.log(result.sha256, result.results[0].closest)
```

For an open project, call `studio.call('audit_glb_gaps', { revision, motion: { fps: 96 }, shot: false, ...gaps })`. Add the same `gaps` object to `optimize_motion` or `balance_export` to reject failing exports automatically. A coarse bake can cut across a bend in the source trajectory. Inspect each candidate’s `gaps.results` for failing pairs, times, triangle indices and nearest world points.

The native and WebAssembly kernels share the triangle search with source gap checks. The GLB reader interpolates rigid transforms and morph targets. The audit includes both endpoints, rounds the requested frequency to whole intervals, and reports the actual rate. Choose 3–600 poses and at most 4,096 pair measurements. The Rust kernel skips collapsed triangles, requires measurable surfaces, and limits each pose to six million position and index entries across instances and twenty million search steps.

These are unsigned surface distances. Use a positive minimum to reject contact and surface crossings. Closed shells can contain one another without touching. Only listed pairs are checked. Without `continuous`, the result covers sampled times only.

With `continuous: true`, Rust additionally splits playback at transform and morph keys. Within each interval it measures the midpoint gap and bounds how far either surface can move from that pose. The bound includes parent rotation, translation, scale and linear morph blending. STEP tracks hold until the next key. The last pose is evaluated separately. The interval search keeps collapsed triangles as segments or points so that the same vertices participate throughout.

Inspect `continuous.results` for each pair. A `clear` result means the numerical bounds fit the requested limits. A `violation` includes a measured witness in seconds and mm. An `unresolved` interval means the search could not establish clearance. Both latter states reject the candidate. Subdivision stops at `maxDepth` (default 10, range 0–20), 65,536 pair evaluations or a shared work budget. Fast motion near a tight limit can exhaust this budget even on valid clips. To retry a failed bake at the witness time, use [local export refinement](CHARACTERS.md#restore-motion-lost-during-export). The sampled extrema remain observations. These floating-point bounds apply to the supported LINEAR and STEP playback model and have no formal proof.

### Route an assembly around moving obstacles

Use `route_motion` from CLI or MCP, or call `routeMotion(frame, options)` in the SDK. The tool distinguishes collisions in authored movement from shortcuts introduced while exporting. The [lamp example](../examples/route-motion.ts) moves a five-part assembly across a sliding rail. Reproduce it in a disposable project.

```sh
AGENTIC3D_HOME=$(mktemp -d) node --import tsx examples/route-motion.ts "../Lamp transfer" --movie
```

The example writes editable source and corrected scenes, both GLBs, a report and optional MP4 previews. The original lamp foot, stem and socket violate the rail clearance. Moving the foot up by at most 5.6 mm carries the entire assembly over the rail. All ten selected pairs clear 1 mm throughout corrected source and delivered playback. The 12 fps export needed two extra keys to bring peak sampled vertex error from 0.210 mm to 0.0144 mm. The movies show authored motion. The GLB measurements apply to the bytes identified by the selected SHA-256.

```js
const result = await studio.call('route_motion', {
  revision, root: 'foot',
  pairs: ['foot', 'stem', 'socket', 'globe', 'shade'].flatMap(first =>
    ['rail', 'floor'].map(second => ({ first, second, min: 1 }))),
  directions: ['+z', '-z'],
  maxShiftMm: 6, maxOffsetSpeedMmS: 12, paddingMm: 0.1,
  hz: 48, candidates: [12, 24], maxRefinements: 4,
  trajectory: { objects: ['foot', 'stem', 'socket', 'globe', 'shade'], hz: 96, toleranceMm: 0.1 }
})
```

Each pair lists a moving mesh on the root or a descendant first and an independent obstacle second. Select every pair that matters. Use a top-level root with a linear position track. Selected parts and ancestors may translate independently and have static rotations. Animated orientation, deformation of checked parts, simulation, loops and retimed clocks are unsupported. Clips may span up to 60 seconds. The planner accepts up to 600 distinct input times and 4,096 combinations of input times and pairs. Supply an optional `window: { start, end }` in seconds to lock the path outside that interval. Both boundary offsets remain zero.

Rust checks the triangles over the original key intervals. If it observes a violation, it sweeps world-axis bounding boxes and computes displacement limits for each candidate direction. Forward and backward passes limit the speed of the added offset. The planner tries the smallest peak shift first, breaking ties in direction order. By default it considers both signs of all three axes. A single route uses one signed axis. Box bounds are conservative and can rule out a viable path. The displacement limit applies to the correction, and the original position track contributes its own velocity. This is a kinematic correction with piecewise linear ramps and no acceleration or force limit.

The source and GLB both use the numerical interval check above. `hz` controls the additional sampled GLB check. Optional `trajectory` and `support` gates apply to the proposed motion. Inspect `before`, `after`, `attempts` and `delivery`. Only `corrected` returns a patch. Apply it with `edit` using the inspected revision as base, then export the resulting revision with `delivery.selected.options`. For `unchanged`, export directly with those options. An unresolved source check without a measured violation returns `unresolved`. A failed search returns `failed`. No status changes history automatically.

## Mesh fusion

Use `fuse_parts` to join closed parts that should share a continuous surface. It works on evaluated triangles from primitives, procedural shapes and indexed assets, including subdivision. The CLI, SDK and MCP use the same command. It writes a new revision and replaces the selected placements with one world-space mesh. Keep the base revision for edits to the original shapes. Restore it with `restore` and fuse again to change the join.

Reproduce the [Gesture comparison](../examples/fuse-gesture.ts) with a disposable project. The script renders each revision from two matched viewpoints and exports the fused project and GLB. Open the printed review paths to reveal labels and inspect the finger joins with the wipe control.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/gesture.json >/dev/null
node --import tsx examples/fuse-gesture.ts
```

To perform the edit alone, use the current revision from `inspect` as `base`. A fresh workspace starts at revision 1 and opening Gesture creates revision 2.

```sh
npm run -s x fuse_parts '{"base":2,"label":"Join palm and fingers","name":"glove","parts":["hand","thumb","index","middle","ring","little"],"resolution":104,"smooth":2.8}'
```

- Select 2–16 distinct authored parts in a static scene. Include all descendants of each selected part. Generated objects and prefab instances cannot be selected. If the inputs use different materials, set `material` to a single existing material ID. Supply a fresh part and asset ID in `name`.
- Use `resolution` from 16 to 160 cells across the longest axis, default 80. The result reports `step` in mm. Allow several cells across features you want to keep. `smooth` controls the blend distance in mm, from zero to a quarter of the longest span. Larger values soften creases and can bridge gaps. The order of parts can affect smooth joins.
- Inspect `components` to see how many connected surfaces remain. One mesh asset can contain multiple shells. Check `audit` for counts and shading diagnostics. Gesture produced one component with 17,022 vertices and 34,040 triangles at about 0.716 mm per cell.
- The sampler rejoins coincident source vertices, checks the edge topology, computes interior winding along parallel lines, and measures triangle distances near the surface. It combines the signed distances in input order and extracts an indexed surface using the same surface nets as the blend shape. It orients normals against incident faces without opening index seams.
- Sampling can round sharp corners, close holes or lose thin features even at zero smoothing. Edge checks do not establish freedom from self-intersections or manufacturing tolerances. Keep independent moving parts separate. The fused mesh has no procedural link to the sources.
- Bounds include 200,000 total input triangles, five million grid points, 100 million candidate point-to-triangle checks and the usual output asset limits. Reduce resolution, blend distance or input complexity if the operation exceeds these bounds.

### Cutting a recess or through slot

Use `subtract` with `fuse_parts` to fit a static shell around existing solids. For example, this SDK request joins two pads and leaves space for a pin.

```ts
const result = await studio.call('fuse_parts', {
  base, label: 'Fit bearing', name: 'bearing',
  parts: ['upperPad', 'lowerPad'],
  subtract: { parts: ['pin'], clearance: 0.15 },
  smooth: 0.5, resolution: 112,
})
```

With subtraction, one target is sufficient. Select up to 16 distinct closed cutters separate from the targets. The engine retains them with their materials and transforms. Remove their placements in a subsequent edit if they were temporary tooling. The pure SDK helper `fuseParts(frame, request)` accepts the same modeling fields without base or label and returns the proposed changes with the report.

The engine first blends the targets. It then subtracts the union of the cutters, expanding each by `clearance` mm (default zero). Cutter size does not change grid spacing. The report includes `removedSamples`, the number of interior grid points excluded across all cuts. The operation fails if the group removes no samples or removes the entire object. A single thin cutter can still be missed when others succeed. Check the resulting geometry against every relevant part.

The requested offset is approximate. Inspect `step`, measured gaps, containment and remaining wall thickness before using the result. The [grip study](../benchmarks/fibers/README.md#fitting-the-envelope) tests separate materials, intersecting details and an unchanged held object. This edit bakes the result and provides no dynamic grip constraint.

### Editable fusion assets

Use `editable: true` on `fuse_parts` or call the SDK helper `editableFusion(frame, request)` to retain a recipe. The default command still bakes an indexed mesh. The two modes use the same sampler and return the same component and grid diagnostics.

```ts
const fitted = await studio.call('fuse_parts', {
  base, label: 'Fit pin', parts: ['block'], name: 'socket',
  subtract: { parts: ['pin'], clearance: 0.1 },
  resolution: 104, editable: true,
})
const wider = await studio.call('edit', {
  base: fitted.revision, label: 'Increase clearance', select: [],
  changes: { fusions: { socket: { subtract: { parts: ['pin'], clearance: 0.3 } } } },
})
const baked = await studio.call('bake_fusion', {
  base: wider.revision, label: 'Prepare for vertex editing', name: 'socket',
})
```

- The output part references the new mesh by asset ID. Other parts and prefabs can reuse it. An editable project holds up to 16 recipes in `fusions`. A recipe and a baked asset cannot share an ID.
- Each recipe snapshots the placements of inputs, their parents and cutters in a private `inputs` map. Moving a retained pin later leaves the socket unchanged. Changes to shared procedural definitions, mesh vertices or subdivision still affect the recipe. Bake a generated input before using it in another editable recipe.
- Patch fields like `smooth` and `resolution` independently. Supply complete `inputs` or `subtract` values when changing those fields. Use `null` for a whole recipe to delete it after removing or replacing its placements.
- The generated `reference` stores the original mesh bounds. Holding these fixed lets an outside face move when an edit removes material. The part dimensions then describe the original reference box. The current mesh may extend beyond it. Bake preserves this frame and all placements. Check the evaluated geometry for the current dimensions.
- Create the fusion from static parts, then animate or simulate its placements. Rebuilding recipes adds work on first load. The process caches up to 32 results with a 32 MiB estimated payload budget. Large input meshes bypass caching. The cache is transient and excluded from project history.

See the [editable grip comparison](../benchmarks/fibers/README.md#editable-grip) for measured storage, geometry and timing.

## Place an assembly on a floor

Use `ground_assembly` from CLI, SDK or MCP to move a static product vertically as a unit. Build the native bindings with `npm run rigid:build`. Preview using the current base revision, then repeat with `preview: false` to apply the verified translation. An assembly already within tolerance keeps its original revision.

```ts
const { revision: base } = await studio.call('inspect', { select: [] })
const request = { base, label: 'Seat product', floor: 'plinth' }
const preview = await studio.call('ground_assembly', { ...request, preview: true })
console.log(preview.before, preview.deltaZ, preview.verified)
```

Choose exactly one of the following.

- `floor` names an authored, unrotated, top-level box. Its top face sets the plane. The selected geometry must fit within the box in XY. The floor and its children remain fixed.
- `planeZ` sets an infinite horizontal plane in world millimetres. No modeled floor is automatically excluded in this mode.

Omit both selection arrays to move all eligible roots and prefab instances. Supply `parts` or `instances` to move only named roots and their descendants. The lowest referenced mesh vertex determines the translation. Child coordinates and prefab definitions stay unchanged. The operation requires an assembly without animation, physics or a game. It preserves orientation, so additional feet may remain above the plane. It does not check stability, compression, or collisions with other objects.

In each measurement, `clearance` is signed in mm, positive above the plane. The default tolerance is 0.001 mm. `embedded` counts objects extending below the tolerance band. `lowestCount` counts objects within tolerance of the assembly minimum. The first 16 appear in `lowest`, with one world point each. To check particular feet or measure a support polygon, use [support](#check-and-seat-supports).

Add `loadXY: [0, 0]` to receive `report.footprint` for a hypothetical vertical load in world coordinates. The convex hull includes every verified contact within tolerance, even beyond the 16 displayed witnesses. The check accepts up to 2048 contacting objects and 500,000 contact mesh triangles. A negative `marginMm` places the load outside an edge. A line or point yields null. Curved surfaces can give very different margins as tolerance varies. The check neither moves parts horizontally nor estimates mass or compliance.

For an in-memory project, `groundAssembly(evaluate(scene), { floor: 'plinth' })` returns the evaluated frame, position patch and report without writing a revision. An optional third argument accepts the compiled rigid WebAssembly module. See [the two headphone designs](../benchmarks/headphones/README.md#floor-contact).

## Check and seat supports

Use `support` through the CLI, SDK or MCP for feet, stands or mounting pads on an infinite horizontal plane. Pick 1–64 visible object IDs and supply the world height in millimetres. For example, with the round four Pip scene loaded, test a hypothetical vertical load at the world origin.

```sh
npm run -s x support '{"objects":["boot16","boot21"],"planeZ":0.29,"loadXY":[0,0],"seat":true,"minMargin":0.02}'
```

- Each clearance is the lowest referenced mesh vertex Z minus `planeZ`. Negative values indicate penetration. Objects within `tolerance` (default 0.001 mm, plus 1e-9 mm for roundoff) count as contacts. Only contacts contribute to the footprint.
- The tool clips mesh triangles at the top of the contact band and projects their convex hull onto XY. `areaMm2` includes empty space between contacts. Increasing tolerance can enlarge the apparent support area on curved geometry. `polygonXY` lists counterclockwise vertices for hulls of up to 256 points. The input limit is 500,000 triangles.
- Optional `loadXY` supplies a fixed world load projection. `marginMm` is the minimum signed distance to an inward-facing edge line. Positive means inside, negative means outside. It is null without a load or a polygon of positive area. Choose the load from the application. A support polygon alone cannot establish mass distribution, friction, joint strength or dynamic balance.
- Read-only checks accept the same revision, temporary changes, motion time, freeze or replay options as `surface_gap`. Set `seat` for static authored parts to request a verified temporary patch. Each selected part moves vertically until its lowest point touches the plane. Descendants follow. Select independent roots only. Siblings stay in place, so attach dependent pieces before fitting.
- With `seat` and `loadXY`, optional `minMargin` requests the shortest common XY translation that meets the edge margin after seating. Corrections require a positive-area hull with at most 256 vertices. Impossible margins fail. Check `fit.shiftXY` and `fit.verified`, then preview `fit.changes` before committing. Check other attachments with `audit_gaps` and verify finite platform edges separately.

## Audit moving loads

Run `node --import tsx examples/carriage-study.ts` to generate two offline HTML reviews and CPU renders beside the repository. The script uses a temporary project. It samples a four-second traversal at 30 Hz, including both endpoints. The assumed 2 kg base and 3 kg payload represent the entire load in this example. The required 2 mm edge margin fails at 43 of 121 samples, first at 1.3 s. At 2 s the center is 6 mm beyond the footprint. Moving the right support from x = 10 to x = 19 mm in a temporary edit brings the minimum margin to 3 mm. See [recorded results](results/carriage.json).

With the [carriage](../examples/carriage.json) loaded, try five samples via CLI, SDK or MCP.

```sh
npm run -s x audit_support '{"objects":["left","right"],"planeZ":0,"loads":[{"object":"base","kg":2},{"object":"payload","kg":3}],"times":[0,1,2,3,4],"minMargin":2,"review":true}'
```

- Select supports with `objects`, `planeZ` and optional `tolerance` as in [support placement](#check-and-seat-supports). The footprint is recomputed at every sample. Use `revision` or temporary `changes` to compare alternatives without committing.
- List 1–64 distinct load objects. Only listed masses contribute. Supply `kg` or use a dynamic body's configured mass. Dynamic compound roots use the fitted assembly center of mass. Other objects use the center of the local mesh bounds transformed to world space. For an asymmetric part you can provide `centerMm` as an offset from its origin in local millimetres. The offset follows rotation without scaling. These inputs affect the measurement only.
- Choose increasing `times` in seconds (default [0]) or `replay` with `inputs` and increasing `ticks`, as in [gap audits](#audit-gaps-during-motion). The limit is 600 samples and 15 million support triangles across the run. Hidden or missing objects stop the audit.
- Every sample needs a positive-area footprint and at least `minContacts` seated supports (default all). Embedded supports always fail. The point where the load meets the plane must meet `minMargin` in mm (default zero). A missing area gives a null margin and is excluded from the lowest finite margin search.
- `summaryOnly: true` keeps just the first failure and lowest finite margin rows, deduplicated. `review: true` writes a standalone HTML timeline with every sample, including when the JSON summary is compact. Review supports up to 256 hull vertices per sample.
- The default load acts vertically. Use the equilibrium option below to test another direction.

### Check tipping and sliding under acceleration

With the carriage loaded, test an acceleration of 5 m/s² toward +X in an assumed downward gravity of 10 m/s².

```sh
npm run -s x audit_support '{"objects":["left","right"],"planeZ":0,"loads":[{"object":"base","kg":2},{"object":"payload","kg":3}],"times":[2],"minMargin":2,"equilibrium":{"effectiveGravityMmS2":[-5000,0,-10000],"staticFriction":0.4},"review":true}'
```

Supply the **net effective gravity** in world mm/s² by subtracting the support acceleration from gravity. This constant vector applies to all selected masses at every sample. Its Z component must be negative. The command uses the supplied vector directly, without inferring accelerations from playback or adding scene gravity.

At 2 s the center is at (18, 0, 14.3) mm. The load intersects the plane at (10.85, 0) mm. This leaves 1.15 mm to the edge and a restoring moment of 57.5 N mm. The result fails the requested 2 mm design margin even though the load remains inside the footprint. The required shear is 25 N and the normal force is 50 N. A friction coefficient of 0.4 can supply only 20 N, so sliding fails independently.

- Each sample includes `loadXY` and `edgeMomentNmm`. A negative moment indicates an overturning load about at least one edge. Zero is the tipping boundary. A missing area gives a null moment. The review shows the mass center as a ring and the load intersection as a dot.
- The report gives `equilibrium.requiredFriction` as shear divided by normal force. The optional `staticFriction` applies uniformly. Omitting it leaves `sliding` null and excludes slip from the pass decision. Equality is the limiting equilibrium.
- This check assumes rigid supports, a horizontal plane and a common translational acceleration. It omits rotational acceleration, impacts, relative motion forces, material failure and events between samples. It cannot predict the subsequent motion. See the [edge moment proof](../verification/README.md#support-edge-moments).

### Estimate reactions from moving masses

Use `inertial` when the selected loads accelerate independently. Supply actual world gravity in mm/s². The audit measures the acceleration of each load center using three consecutive samples, then sums the forces and moments required from a horizontal support plane. The optional `staticFriction` tests the net horizontal force and yaw demand. Choose either `inertial` or `equilibrium`.

Try a recorded movement in [Orchard](../examples/orchard.json) in a temporary project.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/orchard.json >/dev/null
npm run -s x audit_support '{"objects":["deck"],"planeZ":-2,"loads":[{"object":"moon"}],"inertial":{"gravityMmS2":[0,0,-240],"staticFriction":0.5},"replay":{"inputs":[{"x":0,"y":1,"ticks":60}],"ticks":[0,10,20,30,40,50,60]},"review":true}'
```

The seven input ticks produce five interior rows. At tick 10 the point-mass estimate needs about 0.204 N of shear and 0.240 N of normal force. The load is inside the deck footprint but the required coefficient is about 0.851. This is a what-if calculation assuming the deck transmits all the driving force. Game controls can also apply force directly.

- Provide at least three increasing times or replay ticks. Unequal intervals are allowed. For physics scenes, align times to distinct simulation ticks. `inputSampleCount` counts input poses. `sampleCount` counts interior samples. The endpoint poses provide context only.
- Each row reports the required `reaction` and the pressure center in `loadXY`. The signed `yawMomentNmm` is the residual torque about world Z at that center. With `staticFriction` the audit also checks [combined shear and twist](#check-combined-shear-and-twist). A zero or negative normal demand fails with `noCompression` and leaves the pressure center, margin, edge moment and friction ratio null. For these rows `reaction.momentAtReferenceNmm` gives the world XYZ moment about the first load center projected vertically onto the support plane.
- By default the model treats each selected center as a point mass. Include the base and every moving mass that contributes to the load. Supply inertia as described below to include spin. Separate actuator forces and impact impulses are omitted. A replay holds the terminal pose after the game ends. Stop sampling there to avoid an artificial braking signal.
- Compare multiple sample spacings. Differentiation amplifies position noise and keyframe corners can produce large estimated forces. A failed row identifies a demand to investigate. The audit does not integrate a fall or guarantee stability. See the [algebra and tests](../verification/README.md#sampled-support-reactions).

### Account for spinning loads

In an inertial audit, add `inertiaKgMm2` to individual loads that rotate. For dynamic roots, use `"fitted"` to reuse the collider mass, center and tensor, including relative densities. Omit `kg` and `centerMm` for those loads. For an animated rigid part, supply its mass and nine column-major tensor entries in scaled local axes about its load center. The tensor must be symmetric, positive definite and satisfy the principal moment triangle inequalities. The part must keep a constant scale and have no shear.

The [opposed weights example](../examples/rotor-balance.json) isolates a spinning assembly. The shaft is constrained to the Z axis with zero scene gravity to prescribe rotation at 42 rad/s. The audit asks what the base would need to supply under downward gravity of 9810 mm/s². The base and bearing motion are prescribed for this calculation.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/rotor-balance.json >/dev/null
npm run -s x audit_support '{"objects":["base"],"planeZ":0,"loads":[{"object":"base","kg":1},{"object":"shaft","inertiaKgMm2":"fitted"}],"inertial":{"gravityMmS2":[0,0,-9810]},"times":[0,0.025,0.05,0.075,0.1,0.125,0.15],"review":true}'
```

The two weights keep the mass center on the axis but their centripetal forces act at different heights. The required pressure center moves around a circle of radius 12.07 mm. The base extends 9 mm in each Y direction. Four of the five interior samples fail. [The regression test](../tests/support-audit.test.ts) moves both arms and weights to the same height in a temporary edit and recovers a 9 mm margin at all five samples.

The row’s `reaction.spinTorqueNmm` gives the sum of the intrinsic torques in world XYZ. These torques contribute to the pressure center and yaw demand. The estimate uses the shortest arc between sampled orientations. For loads with inertia, the audit rejects intervals where the summed absolute Euler travel of the authored part and ancestor tracks reaches a half-turn. This conservative bound includes loop seams and reversals, so even rotations that cancel can require finer sampling. The audit also measures simulated body rotation at every tick between observations, including in game replay. If a dynamic body's reported spin alone could cover a half-turn in one tick, decrease the physics timestep. Otherwise use a smaller `maxStep`. The guard cannot recover unobserved motion within a simulation tick. It does not apply to point masses. Check convergence at finer sampling, especially for changes of rotation axis. The [spin proof](../verification/README.md#rotating-loads) covers the torque identity.

#### Reproduce a missed turn

With the same opposed weights, `"times":[0,0.15,0.3]` spans 6.3 radians per interval. The endpoints alone look nearly stationary. Both backends now reject this schedule for the fitted shaft. Set `maxStep` to the 120 Hz timestep to inspect every simulated tick.

```sh
npm run -s x audit_support '{"objects":["base"],"planeZ":0,"loads":[{"object":"base","kg":1},{"object":"shaft","inertiaKgMm2":"fitted"}],"inertial":{"gravityMmS2":[0,0,-9810]},"times":[0,0.15,0.3],"maxStep":0.008333333333333333,"summaryOnly":true}'
```

Local results on the example with only the backend varied follow. Negative margin means the required pressure center lies outside the base.

| Maximum interval | Failed interior samples on each backend | Native minimum margin | Rapier minimum margin |
| --- | --- | --- | --- |
| 3 ticks | 8 of 11 | −1.621 mm | −1.608 mm |
| 2 ticks | 8 of 17 | −2.930 mm | −2.924 mm |
| 1 tick | 16 of 35 | −2.945 mm | −2.938 mm |

Both engines find a larger excursion at the finer spacing. Add `"staticFriction":1,"checkFriction":true` inside `inertial` and `"review":true` at the top level of the command above. The native example submits all 35 interior samples. Lean confirms 16 tipping failures and checks contact evidence at the other 19 samples. In the offline review select **Lowest margin** to see the highlighted edge and the pressure point 2.945 mm outside it. These are sampled minima. The rotation guard runs during scene evaluation, outside the Lean check of the saved observations.

### Check combined shear and twist

An object can twist even when its load stays centered and its net horizontal force is zero. This temporary carriage study applies a prescribed angular acceleration to a 1 kg load. Its horizontal footprint extends 12 mm by 9 mm from the center, so the farthest corners have radius 15 mm.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/carriage.json >/dev/null
npm run -s x audit_support '{"objects":["left","right"],"planeZ":0,"times":[0,0.25,0.5],"loads":[{"object":"base","kg":1,"inertiaKgMm2":[1000,0,0,0,1000,0,0,0,2000]}],"inertial":{"gravityMmS2":[0,0,-1000],"staticFriction":0.5},"changes":{"animation":{"duration":1,"loop":false,"tracks":[{"target":"parts.base.rotation","keys":[{"time":0,"value":[0,0,0]},{"time":0.25,"value":[0,0,11.25]},{"time":0.5,"value":[0,0,45]}]}]}}}'
```

With 1 N of normal force and friction coefficient 0.5, the corners can supply at most 7.5 N mm. The requested yaw moment is 4π N mm. The row fails with `twist` despite a 9 mm edge margin. Set the coefficient to 1 to see a feasible contact distribution.

- `reaction.shearXYN` gives the horizontal reaction in world axes. `requiredFriction` and `sliding` address net shear alone. The combined check runs for a nonzero yaw demand when the pressure center is supported, the normal force is positive, and the specified coefficient covers net shear. With zero yaw, proportional traction at every loaded point suffices.
- A feasible row supplies `friction.contacts` with world `pointXY` in mm and `forceN` in XYZ. This is one possible distribution. Infeasibility adds `twist` to failures. A numerical limit or a hull larger than 4096 vertices produces `frictionUnresolved` and fails the audit without claiming physical impossibility. Offline reviews retain their 256-vertex limit.
- The check assumes rigid coplanar contacts, identical isotropic Coulomb friction and unrestricted redistribution of normal force. It excludes adhesion, local spin resistance and pressure limits. See the [solver and verification notes](../verification/README.md#combined-contact-friction).

### Verify friction evidence with Lean

Add `"checkFriction":true` inside `inertial` in the carriage example above. Keep `staticFriction` set. The [Lean setup](../verification/README.md#combined-contact-friction) is optional for ordinary audits.

Read two results separately. `frictionProof.status` reports whether Lean accepted the supplied contact evidence. `passed` reports whether the design meets the audit requirements. The carriage at coefficient 0.5 returns `verified` and `passed: false` because the checker confirmed that the requested twist exceeds the contact capacity.

- The audit writes `support.json` and a standalone Lean file. New exports have `frictionProof.version` equal to 2. The SDK can still verify version 1 friction evidence on its own. Use a new export to pin a version 2 replay. Use `frictionProof.observations` and `frictionProof.proof` to locate them. A compact timeline still checks all eligible samples.
- To reproduce the result, repeat the same request at the saved revision and replace `true` with an object containing the previous `sha256` and optionally `leanSha256` from `frictionProof`. The command compares the regenerated observations and, when supplied, proof source before running Lean. A mismatch stops the check.
- `samples` lists submitted times or ticks. `unchecked` lists skipped rows such as a positive normal demand without footprint area, a negative margin within 10⁻⁹ mm of zero or an unresolved friction solve. If none can be submitted, the status is `noEvidence`. A requested check requires verified evidence at every interior sample for the overall audit to pass.
- `frictionProof.noCompression` lists submitted samples with zero or negative normal demand. Check `status` before relying on the evidence. Zero means the support carries no weight. A negative reaction would require a downward pull, which ordinary compressive contacts cannot supply. Neither proves physical separation. The audit requires positive compression even during valid free fall. See [normal force verification](../verification/README.md#nonpositive-normal-reactions).
- `frictionProof.tipping` lists submitted samples with a tipping witness. Check `status` for verification. The endpoints in `limitingEdgeXY` run counterclockwise around the footprint. The checker requires all vertices on or to the left of this edge, the pressure center strictly to the right and a negative reconstructed moment about the edge. A positive design margin can fail even with the center inside. That alone does not show tipping.
- With `loadSharing` or `normalLimitsN`, `frictionProof.jointSamples` identifies rows submitted with per-support evidence. For a feasible row Lean checks each contact against its own patch vertices, sums the vertical forces per support and checks each limit with a relative rounding allowance of 10⁻¹². It also checks the combined forces and moments. For an excluded row it verifies a lower bound on each patch’s contribution along the separating direction, then combines those bounds using the force limits. Even the most favorable split must miss the target by more than half the reported gap. The patch geometry and limits are inputs. Pin the packet digest to bind them to an audit.
- A pure normal overload can leave a row unchecked. A proof of tipping or excessive total shear can apply independently of the limits. Check `jointSamples` for the exact scope of per-support evidence.
- A proof request supports up to 64 interior samples, 256 outer footprint vertices per submitted sample and 2048 vertices in total including patch vertices. Split longer motions with one neighboring pose on either side of each interval.
- Version 2 includes the sampled motion of each mass. Lean checks that the motion implies the reported forces, pressure center and yaw. It relies on the supplied footprint, mass properties and poses. The encoder converts times and proposes angular rates. Lean checks the shortest rotation between each pair of sampled orientations against the proposed rate. Regenerate the Lean digest when upgrading the checker. Older version 2 packets can still be checked independently. Regenerating an audit that previously skipped tipping or nonpositive reaction rows changes its observation digest too. Scene evaluation, integration and the accuracy of sampling remain outside the proof. See [verification scope and tolerances](../verification/README.md#checking-individual-support-observations).

## Continuous material bands

Use one sweep for a curved part with multiple finishes. `bandedTube(materials, path, radius)` in [compose](COMPOSE.md) creates one definition and returns the part IDs of consecutive material runs. The array of material IDs has one fewer element than the path. To close a loop, repeat the starting point and radius at the end. Run `node --import tsx examples/coil.ts` from studio to create the Signal cable scene, PNG and GLB beside the repository.

For direct JSON authoring set `sweepSpans: [start, end]` on each procedural part. Index zero is the segment from path point zero to one. End is exclusive. For example, [0, 2] and [2, 5] cover five spans. Use one shared asset and identical transforms. Dimensions and position describe the full path. The renderer builds the whole sweep before selecting spans so neighboring regions share the same vertices and shading at the cut. Only outer ends have caps. Each band remains a separate object for selection and material edits. Moving one independently can open a gap. Clear the range with null to use the whole mesh. The [CAD exporter](CAD.md) checks for complete coverage before producing a solid.

For existing independent tubes, run this CLI or MCP operation on a static scene with the actual base revision and part IDs.

```sh
npm run -s x join_sweeps '{"base":2,"label":"Join cable","asset":"cable","parts":["lead","stripe","end"]}'
```

List two or more complete circular sweeps in path order. Each end must coincide with the next start, including radius, within 0.0000001 mm. The operation uses world coordinates, supports rotations and uniform scaling, and bakes parent transforms into the new definition. It preserves part IDs and materials and leaves original shape definitions available. It rejects parents with attached children, already sliced parts, animation, games and physics. The combined path must pass ordinary sweep clearance checks and fit within 128 points. Joins replace flat ends with shared miter sections. Check clearance against nearby objects afterwards. Invalid or stale edits do not advance history.

## Surface fibers

Store a live layer in the scene when the source or styling may change. The layer ID becomes the child object ID. The engine generates the triangles during evaluation and keeps only the recipe in project history. Editing source dimensions or geometry regenerates the surface distribution. A seed reproduces the layout on an unchanged surface.

```ts
const added = await studio.call('edit', {
  base, label: 'Add grass', select: [],
  changes: { fibers: { grass: {
    source: 'tile', count: 640, length: 2, radius: 0.05,
    mask: { axis: [0, 0, 1], minDot: 0.95 }, seed: 7,
  } } },
})
await studio.call('edit', {
  base: added.revision, label: 'Trim grass', select: [],
  changes: { fibers: { grass: { length: 1.5 } } },
})
```

Use `{ fibers: { grass: null } }` to delete a layer. Each layer counts toward the 512 part limit and the project allows up to 100,000 live strands. A layer inherits motion and visibility from its source. A frozen simulation bakes contact and avoidance layers and keeps other visible recipes editable. GLB export includes the generated triangles.

### Strand dynamics

Add `dynamics` to a live fiber layer and provide a physics clock. Both native and Rapier worlds use the same strand solver. The source may be a static part, a driven part, a rigid body or its child. A scene with only moving fibers can leave `bodies` empty. The following fields belong in an assembly with a part named `pad`.

```json
{
  "physics": {"backend":"native","dt":0.008333333333333333,"substeps":2,"bodies":{}},
  "fibers": {
    "pile": {
      "source":"pad","length":10,"radius":0.21,"count":1152,
      "mask":{"axis":[0,0,1],"minDot":0.99},
      "dynamics":{"frequencyHz":9,"bendHz":12,"damping":12}
    }
  }
}
```

- Increase `frequencyHz` for a stronger return to the authored shape. `damping` controls decay of relative velocity per second. Set `dynamics` to null to remove the simulation. The baked `grow_fibers` operation stores a static mesh.
- Optional `bendHz` (positive, up to 1000 Hz) couples the joint and tip to resist changes in the strand's rest curve. Use it for upright bristles that would otherwise buckle under their own weight. It changes the material response. Omit it for the original independent restoring springs. The top-level `bend` still shapes the rest geometry. Check [timestep sensitivity](PHYSICS.md#check-timestep-sensitivity) before choosing settings.
- Each strand has a fixed base ring and two moving points, the middle ring center and the tip. They inherit rigid motion and respond to gravity and acceleration at each physics substep. The solver uses two coupled length corrections with bending enabled or four sequential passes otherwise. A final projection preserves both segment lengths. Both segments keep at least 12% of their length along the outward normal to prevent inversion.
- Inspect `strands.pile.count` and `strands.pile.maxTipDisplacementMm` in a simulation sample or `world.strandState()`. The displacement is the largest current tip offset from the moving rest shape. In a sandbox, add the layer to `trace_game.watch` and read `objects.pile.strands`. The SDK's `world.strandGeometry("pile")` returns local geometry before visual compression.
- `motionFrames`, previews, frozen scenes, videos, GLB animation and offline sandbox games consume the same evolving geometry. Fixed-step integration runs even between sparse samples. Fractional rigid impact captures use the completed tick's strand shape. Sampling limits for [deforming layers](#compressing-fibers-against-a-moving-box) still apply.
- Set `dynamics.selfCollision` to true for contact within a layer. The collision radius grows from zero at the pinned root to 60% of the authored radius at the middle ring, then tapers to zero at the tip. This allows crowded anchors. The rendered base stays full width. Each pass alternates separation and length correction. Set `dynamics.collisionIterations` from 1 to 32 to cap passes per substep. The default is four. `contactingStrands` counts distinct strands corrected in the most recent substep. Dense layers can be expensive, so this defaults off.
- Set the same `dynamics.collisionGroup` ID on dynamic layers that should touch. This is independent of `selfCollision`. For example, two layers with `"dynamics":{"frequencyHz":12,"damping":15,"collisionGroup":"brushes"}` interact with each other while each ignores its own strands. Enable both options to include both kinds of contact. The smaller iteration cap applies to each pair. The [opposing brushes example](../examples/paired-brush.ts) uses different radii and independently moving carriers.
- Set `dynamics.relativeMass` to weight each mobile node during contact across layers. The default is 1 and the range is 0.0001 to 10000. With matching contact geometry, a node of weight 4 receives one quarter of the displacement and velocity change of a node of weight 1. Both layers still use their own spring and damping settings. Radius alone does not set mass. These weights do not change gravity or rigid body mass.
- Inspect `collisionPasses` and `overlappingLinks` after the final length projection. The first counts passes that moved nodes. The second counts tapered link pairs still overlapping. Two strands can contribute up to four pairs. At tick zero this measures the initial groom before corrections. `world.strandState("pile")` limits inspection to one dynamic layer.
- `maxSquaredDeficitMm2` measures the largest positive difference between squared combined radius and squared centerline distance over all link pairs. The tolerance is 10⁻¹⁰ times the square of the smaller middle radius. `worstOverlap` records the two zero-based link indices, interpolation parameters `s` and `t`, and depth in mm at that witness. Link 2i runs from strand i's middle to its root, link 2i+1 from middle to tip. Depth at the squared-deficit maximum can differ from the maximum linear depth. A clear layer omits the witness. For a contact across layers, `secondLayer` names the owner of the second link. Each index is local to its layer. Both participating layers count each shared pair in `overlappingLinks` and `crossLayerLinks`. To count distinct overlapping pairs across a scene, sum `overlappingLinks` and subtract half the sum of `crossLayerLinks`.
- In `simulate` and `trace_game`, request `"stop":{"kind":"strandOverlap","entity":"pile","atLeastMm2":0.001}` to stop at the first completed tick reaching that squared deficit, even between samples. Enable self-collision or assign a collision group. Include `"watch":["pile"]` for the full game sample. Reading a layer scans its group once per changed state. See the [Pip and brush comparison](../benchmarks/fibers/README.md#residual-strand-overlap).
- To catch fast crossings, add `"ccd":true` inside `dynamics` on either participating layer. Enable `selfCollision` for pairs in the same layer or a shared `collisionGroup` across layers. The default still tests only the substep endpoints. The first separation pass sweeps the tapered links between their previous and predicted world positions. A swept correction removes inward relative normal motion with equal mobile-node weights and keeps tangential motion. Later passes correct endpoint overlap and restore lengths. Initial penetration uses the ordinary endpoint solver.
- To transfer attachment loads and root impacts back to dynamic bodies, set `physics.strandNodeMassKg` on the scene. A value of 0.000001 gives each mobile node one milligram before multiplying by the layer's `relativeMass`. The [brush comparison](../benchmarks/fibers/README.md#carrier-reaction) uses this setting. Omit the field for one-way motion. Read [attachmentLoad](PHYSICS.md#swept-fiber-reactions) to measure spring, damping and constraint loads even with CCD disabled. For a swept crossing, only the fraction of the impulse carried by a pinned endpoint acts on its body. A hit entirely between two mobile halves gives no direct kick to either carrier.
- Use `"stop":{"kind":"strandLoad","entity":"fine","metric":"forceN","atLeast":0.0009}` to catch a [carrier load peak](PHYSICS.md#carrier-load-peaks), including impacts. Set the metric to `torqueNmm` to monitor twisting. This works without collision groups for attachment loads.
- Use `"stop":{"kind":"strandSweep","entity":"fine"}` in `simulate` or `trace_game` to stop on the first completed tick where the named layer received a swept correction. `firstSweepFraction` is the earliest corrected fraction within the tick, or null. `sweptCorrections` counts link corrections across all substeps. The capture stores the completed tick. A resolved crossing can trigger this stop with zero remaining overlap. Inspect `sweepLimitHits` for searches that reached the subdivision or work limit. Reduce the timestep or increase physics substeps for unresolved searches. See [the moving brush benchmark](../benchmarks/fibers/README.md#continuous-strand-contact).
- Sweeps use straight paths between sampled nodes. Carrier rotation between samples, earlier pair corrections, finite precision and the search budget can affect the result. Fast crossings and residual overlap in dense bundles remain possible. Layers in separate groups ignore one another. `avoid` selects roots at rest. Optional `compressAgainst` fits the moving geometry to one box at sample time without changing the simulated velocities. Static `supportPlane` cannot be combined with dynamics.

Run `node --import tsx benchmarks/fibers/brush.ts --movie` to generate [Brush](../examples/brush.ts) as JSON, a still, an animated GLB and MP4. Omit `--movie` to skip video or add `--rapier` to switch the carrier backend. The local 1,152-strand run measured mean tip X offsets of −1.90 mm during acceleration at tick 20 and +1.98 mm after stopping at tick 37.

### Resting fibers on a plane

Use `supportPlane: { normal: [0, 0, 1], offsetMm: -3 }` to keep all strand vertices above local Z = −3 mm. The normal is normalized. The offset is signed distance along it from the source origin, in local millimetres after scaling. Set the field to null to clear it. For a world plane, transform it by the inverse source pose as in the [contact example](../benchmarks/fibers/contact.ts).

A strand that crosses the plane compresses along the normal around its root. Tangential coordinates are unchanged. Roots on or below the plane and nearly collapsed strands fail validation. This static groom moves with the source. It cannot follow an independent moving collider or detect arbitrary surrounding solids.

### Simulating contact with solid bodies

Set `fibers.brush.dynamics.solidContacts` to a list of one to 32 distinct physics body IDs. Fixed, kinematic and dynamic boxes, spheres and cylinders work with both backends. This opt-in list directly selects targets independently of rigid collision layers. Disabling a target skips it during the solve. Use the [press fixture](../examples/press.ts) to try a moving plate.

```json
{
  "frequencyHz": 12,
  "bendHz": 18,
  "damping": 16,
  "solidContacts": ["shoe"],
  "collisionIterations": 12
}
```

The solver checks both links, including interior hits that miss both mobile nodes. The lower link spans the full root radius to 60% at the joint. The upper link tapers to zero at the tip. At each substep the solver handles fiber pairs first, then solid targets in list order. It removes closing normal velocity and moves the nodes out of the solid while preserving link lengths and tilt limits. The solid pass has its own iteration budget from `collisionIterations`, four by default. Infeasible constraints, trapped roots, multiple obstacles and finite iterations can leave overlaps. A solid correction can also move neighbors back into one another.

By default contact changes the strand only. Set `physics.strandNodeMassKg` for reactions at the carrier and dynamic target, scaled by `dynamics.relativeMass`. This uses inelastic normal impulses and separate positional corrections. Friction defaults to zero. By default the solver checks only substep ends. Add `"ccd":true` in the layer's `dynamics` to search for crossings between samples. A carrier certificate cannot currently select a body that is also a solid contact target.

Set `dynamics.solidFriction` between 0 and 10 for one Coulomb coefficient across the layer's listed targets. This explicit value is independent of rigid body friction. A positive value requires `solidContacts`. For an approaching contact, the solver tries to stop slip while maintaining zero normal speed. If that requires too much tangential impulse, the solver limits it to the coefficient times the normal load and opposes the remaining slip. Rotation and the pin's reaction can couple all three directions. Friction changes velocity and affects subsequent integration. It does not pin a resting bristle permanently.

With positive friction, `solidContact.friction` reports the coefficient and counts of sticking, sliding and fallback impulses this tick. A nonzero `limitHits` means an ill-conditioned solve used the normal impulse alone. See [impact laws](../verification/README.md#declare-impact-laws) to check the local response independently.

Inspect `world.strandState('brush').brush.solidContact` in the SDK or `strands.brush.solidContact` on a simulation frame. The report contains the tick's correction count, body IDs in first encounter order and, when applicable, net impulses on dynamic targets in `impulseKgMmS`. Repeated corrections of one link count separately. The optional `peak` describes the deepest discrete correction in the tick, while `residual` describes the deepest overlap still present at inspection, including at spawn. Both give the body, link, one-based substep (zero before stepping), parameter t and depth in mm. For strand i, link 2i runs from joint to root and 2i+1 from joint to tip, with t zero at the joint.

With CCD, `solidContact.firstSweep` records the earliest detected entry, its body, link, link coordinate `t`, one-based substep and `fraction` of the whole tick. `sweptCorrections` counts at most one entry per strand and target per substep and is included in `corrections`. For the reported link, `lowerFraction` is the earliest time the search could not rule out and `fraction` is a sampled penetration beyond the 0.00000001 mm tolerance. Both are fractions of the whole tick. With zero `sweepLimitHits` the bracket spans at most 2⁻²⁴ of a substep, up to floating-point rounding. A nonzero `sweepLimitHits` means at least one search exhausted its depth or work budget without ruling out contact or narrowing entry to that precision. Treat that tick's timing or absence of contact as inconclusive and retry with smaller substeps.

The search interpolates nodes and body centers linearly and uses the shortest rotation between poses. Keep turns below 180 degrees per substep. The solver applies the incoming normal impulse and carries the supporting plane to the end pose before the discrete pass. It processes targets in list order without rewinding the rigid simulation. Links that start embedded rely on the discrete pass. This can miss separation and reentry during one substep.

Use `"stop":{"kind":"strandSolid","entity":"brush","body":"shoe"}` in `simulate` or `trace_game` to stop at the first tick with a correction even if the tick ends clear. Omit `body` for any listed solid. Include the layer in the game's `watch` list to inspect its state. [Benchmark commands and limitations](../benchmarks/fibers/README.md#physical-bristle-press).

### Compressing fibers against a moving box

For visual compression at sampling time, set `fibers.brush.compressAgainst` to the ID of another authored box part. Set it to null to remove visual compression. A simulated solid cannot also be the visual compression target for the same layer. Choose either this field or `supportPlane`. Use `avoid` separately to remove strands at rest. The one-shot `grow_fibers` command bakes only the current pose.

The solver uses the sampled box and layer transforms after rigid motion. It selects a separating face for each strand and scales along its normal to keep all seven vertices outside the box. At a grazing edge this can compress a strand early. For shallow rigid overlap, the embedded base can move inward by up to 10% of strand height projected onto the face normal. Deeper burial can leave no valid placement and raises an error. Each pose starts from the original seeded layout. Release is immediate. This one-way visual response adds no forces, strand inertia or self-collision.

Run `node --import tsx examples/fiber-press.ts --movie` to generate the [brush example](../examples/fiber-press.ts) as JSON, PNG, animated GLB and MP4. Omit the flag to skip ffmpeg. Motion sampling, frozen poses, movies, standalone sandbox play, replay capture and the studio timeline use the same compression routine. Hiding the contact box restores the visible layer to its uncompressed shape. Timeline previews allow one million deforming vertex samples. Animated GLB uses position morphs with up to 128 distinct non-base shapes per mesh and two million total morph vertices. Interpolated frames between samples can overlap. Increase the sampling rate to reduce that error.

### Avoiding adjacent solids

For an editable layer, use `{ fibers: { grass: { avoid: ['path', 'house'] } } }` in an edit. The same optional `avoid` array works on `grow_fibers`. Each entry names a different closed, consistently wound authored part. Up to 32 are allowed. Set it to `[]` to clear the filter.

The engine tests world-space bounds of tapered sections for surface crossings and containment. It subdivides ambiguous bounds along the strand up to four times. The check is conservative and may omit a near miss. The seed and candidate count still determine the unfiltered layout. No replacement samples are drawn. In the baked receipt, `count` gives retained strands, `omitted` reports rejections when filtering, and `areaMm2` measures source area before avoidance. Complete occlusion fails the edit.

The filter uses the authored pose. During playback the surviving strands stay attached to their source, even if the obstacle moves. Freezing bakes filtered layers to preserve that selection. This adds mesh data to the frozen scene. Unfiltered layers keep their recipes. Strands may still overlap one another or unlisted objects.

### Baking for vertex editing

Use `grow_fibers` to add tapered geometry to a named authored part. The command stores a mesh asset and a child part with the same new ID in one revision. It returns the revision, name, strand count, eligible area in square millimetres and triangle count. The SDK also exports `growFibers(frame, options)` for generating a patch without writing.

```ts
const {revision:base}=await studio.call('inspect',{select:[]})
const coat=await studio.call('grow_fibers',{
  base, label:'Brush the upper face', source:'tile', name:'pile',
  count:2000, length:2, radius:0.06, seed:7,
  mask:{axis:[0,0,1],minDot:0.95}, comb:[1,0,0], bend:0.6
})
```

- The source must be an explicit scene part. Primitive, imported, subdivided and procedural surfaces use the evaluated triangles. The optional material defaults to the source material.
- Root sampling is stratified by triangle area after scaling. Local winding defines outward facing. The optional mask keeps triangles whose unit normal has at least the specified dot product with the normalized local axis.
- Length is nominal height above the surface in mm. Variation defaults to 0.25, giving a uniform ±25% height range. Radius is the base radius in mm. Each root starts 4% of its height inside the surface.
- The normalized comb direction projects onto each triangle. Bend scales that tangent by strand height. Spread adds random lateral displacement up to the specified fraction of height. Use zero spread and variation for regular bristles.
- Each closed strand uses seven vertices and ten triangles. A single asset holds up to 14,285 strands. The child inherits parent translation and rotation. Regenerate baked fibers after changing the source dimensions or geometry. Overlapping surfaces can produce hidden strands. Fibers can intersect each other and have no independent dynamics.
- These are ordinary mesh surfaces with the assigned material. Dense coverage increases rendering cost and baked asset size. Use selected field reads to avoid transferring the entire asset when checking edits.

Run `node --import tsx examples/meadow.ts` to generate the [miniature meadow](../examples/meadow.ts) with editable JSON, a CPU render and GLB. The [character study](../benchmarks/fibers/README.md) shows the same process on curved geometry.

## Loft between profiles

A `loft` connects parallel XY profiles along local Z and closes both ends. Use it for a hull, a canopy or a changing product silhouette. A part's dimensions scale the completed solid to its bounding box. Rotate the part to change the axis.

```json
{
  "kind": "loft",
  "steps": 4,
  "rounding": 5,
  "sections": [
    {"z": 0, "profile": [[-2,-1],[2,-1],[2,1],[-2,1]]},
    {"z": 3, "profile": [[-3,-1],[3,-1],[2,2],[-2,2]]},
    {"z": 8, "profile": [[-1,-1],[1,-1],[1,1],[-1,1]]}
  ]
}
```

- Use 2–64 sections at strictly increasing Z. Supply 3–32 convex counterclockwise XY controls per section. Keep the count and starting feature consistent. Leave the loop open in the input.
- `steps` (1–16) subdivides each axial interval. The Rust kernel interpolates corresponding coordinates with monotone cubic Hermite curves. One step directly joins input stations.
- `rounding` (1–12) sets samples per span of a periodic cubic B-spline. Rounded contours stay inside the control polygon and generally miss its corners. One preserves the polygon. Both options default to 4.
- Use `creaseAngle` to separate cap normals from the sides. The base mesh budget is 65,536 vertices including two cap centers. Shading splits can increase the final vertex count.
- The kernel rejects nonconvex sampled sections and corresponding edges that turn 90° or more between successive sampled loops. These checks cannot certify manufacturing quality or rule out all self-intersections. STEP output uses triangulated geometry.

Build both bindings with `npm run rigid:build`. Run `node --import tsx examples/loft-coupe.ts ../Coupe` for a [procedural car](../examples/loft-coupe.ts) with a lofted body, canopy and roof. Its wheels are visual parts. The [driving example](../examples/canal-sprint.json) is separate.

## Guided strand bundles

Run `npm run rigid:build` before using `groom`. The native Rust and WebAssembly implementations generate tapered triangle tubes around cubic guide curves. Use a bundle for a lock of hair, a tassel or a curved brush. For short fur sampled across a surface or physically simulated bristles, use [surface fibers](#surface-fibers).

From an assembly with the material `clay`, call the SDK as follows. The CLI and MCP accept the same argument object.

```ts
const { revision: base } = await studio.call('inspect', { select: [] })
const layer = await studio.call('groom', {
  base, label: 'Swept tuft', name: 'tuft', material: 'clay',
  guides: [
    [[0,0,0],[0,0,3],[1,1,5]],
    [[2,0,0],[2,0,3],[4,1,5]],
  ],
  count: 40, radius: 0.03, width: 0.3, steps: 5,
  wave: 0.06, turns: 1.5, clump: 0.65, seed: 12,
})
await studio.call('edit', {
  base: layer.revision, label: 'Thicker tuft',
  changes: { groomEdits: { tuft: { count: 60 } } },
})
```

- Guides use XYZ millimetres in world coordinates or relative to an optional parent part. Place the first point slightly inside the supporting surface. Parent motion carries the bundle. There is no automatic attachment to a deforming mesh, collision detection or strand dynamics.
- Supply 1–256 guides with the same number of points (2–64), ordered from root to tip. Avoid coincident points and abrupt reversals. Curves can intersect themselves or one another.
- Each guide gets `count` strands. Width is the root disk radius. Clump controls convergence toward the tip. Wave is a radial displacement in mm. Turns sets its frequency. Preserve the seed and guide order when increasing density to retain existing roots.
- Each strand uses `rings = steps × (points − 1)`. Allow at least four rings per wave turn. A strand uses `3 × rings + 1` vertices and `6 × rings − 2` triangles. Split into multiple bundles above 100,000 vertices. Native still rendering also limits total scene triangles to four million.
- The scene stores guides and a fixed placement reference. Use `groomEdits` by shape ID to preview or commit a field change without sending all the curves. Replacing `guides` replaces the whole list. The SDK also exports `groomGeometry(settings, wasmModule?)` for raw local positions and indices.

## Deliver a product revision

Use `deliver_product` through CLI, MCP or the SDK for a static scene already in the workspace. Pin the revision and use ordinary edit fields in `changes`. The command leaves project history unchanged. Replace the example IDs with names from your project.

```ts
const delivery = await studio.call('deliver_product', {
  revision,
  changes: { materials: { trim: { color: '#e5c48f' } } },
  ground: { floor: 'plinth', requireContacts: ['leftFoot', 'rightFoot'] },
  product: { heightMm: 200, turntableSeconds: 4, review: true },
})
console.log(delivery.folder, delivery.ground?.verifiedContacts)
```

The folder contains editable `scene.json`, `result.png`, `product.glb`, optional offline `review.html` and `delivery.json`. The manifest records SHA-256 hashes for the scene, PNG and GLB. Replay its `request` field with the same command in the original workspace while the revision is available. Replay pins the resolved backend. Different hardware or engine versions may change the image. To retain a design as a new revision, use `replace` with the delivered scene and the current base.

The PNG defaults to 1024 square, 64 samples, progressive sampling, filmic tone mapping, denoising and the saved exposure. Use `autoExposure: true` to meter again. The GLB alone uses the requested height and rotation. The command excludes the named floor object by default. For additional stage geometry, supply the complete `product.exclude` list including the floor or provide `product.include`. A GLB can contain a different selection from the rendered scene.

Grounding is optional and requires a static assembly. `requireContacts` also works with `ground_assembly` and the assembly builder's `save`. It checks each evaluated ID against the world plane after moving the assembly. Every named object must belong to the grounding selection and touch within tolerance. Product export must retain these IDs. Grounding checks the source geometry. For product deliveries, the exported GLB is checked again after scaling and simplification. Neither test estimates balance under load.

### Read the delivered geometry checks

With `deliver_product` or a product in Compose `save`, inspect `audit` in the result. The delivery manifest also records this field. Before rendering or writing output, the studio decodes its own GLB and checks the default scene's mesh names, material assignments by name, and triangle counts when simplification was requested. The Rust kernel measures referenced vertices using the decoded world transforms. It ignores unused vertices and accessor bounds.

- `heightMm` and signed `heightErrorMm` describe the delivered product. The height check allows the larger of 0.001 mm and one part per million of measured height to accommodate floating point storage.
- `contacts` lists clearance in delivered mm for each required object. The plane and source tolerance scale with the product. A failed contact stops delivery and identifies the object. Omit simplification or correct the source if a support moves.
- `turntableSeconds` is the decoded duration when requested. The check requires a single root rotation and the expected five quarter-turn key poses and times with linear quaternion interpolation. It does not test pivot centering, shading or playback in every viewer.

This check targets the studio's product layout. The lower-level `export`, `compile_glb` and SDK `glb` paths do not perform this readback.
