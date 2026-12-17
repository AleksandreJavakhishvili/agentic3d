# Working in Agentic3D

Use the command layer for scene work. Editing TypeScript is only necessary for new capabilities. No GUI automation required.

## Scene workflow

1. Run `npm run -s x inspect` or MCP inspect. Keep the returned revision. Read generators for parameter limits and objects for per-instance bounds. All coordinates use millimetres, Z up.
2. Render a small test with temporary changes. Compare the actual PNG and exposure metrics. Pin revision when comparing candidates. A render never commits changes.
3. Apply the selected changes with edit and a descriptive label. Set base to the revision you inspected. On conflict, inspect again, review the difference, and merge intentionally.
4. Run export for scene.json and model.glb. See [portable shots](docs/SHOT.md) for renderId, compile_glb and import_shot. Use cad for STEP or STL. Keep the source JSON for editable construction history. See [the objective](docs/GOAL.md).
5. To recover, use history and restore. Restore creates a new revision. Prior renders remain available under their source revision through renders.

The CLI uses the same tool names and argument objects as MCP. Start with `npm run -s x --compact help` and request `npm run -s x help COMMAND` for one complete schema. For a new procedural script, include `npm run -s brief -- path/to/make.ts` output in the artist's initial context. Pass a single dash as the argument to read JSON from stdin. CLI errors go to stderr and return a nonzero status. MCP failures return isError.

### Example on a new project

```sh
npm run -s x generators
npm run -s x render '{"revision":1,"label":"Cool key","width":480,"height":360,"samples":8,"changes":{"materials":{"stone":{"color":"#bce4ff"}},"lights":{"key":{"power":1730}}}}'
npm run -s x renders '{"revision":1,"includeScene":true}'
npm run -s x edit '{"base":1,"label":"Cool key","changes":{"materials":{"stone":{"color":"#bce4ff"}},"lights":{"key":{"power":1730}}}}'
npm run -s x history
npm run -s x restore '{"base":2,"revision":1,"label":"Restore original"}'
```

For independent scenes, use replace with the complete scene object, base and label. The local shortcut `npm run open -- examples/assembly.json` takes the current revision as its base. Use a separate AGENTIC3D_HOME when experimenting. Agents can also use replace with a scene returned by renders to commit a candidate.

### Assembly

Create a scene with generator assembly, empty parameters and at least one named part. Parts may also be added to generated models. Use box, cylinder, cone, sphere, mesh or procedural. For the last two set asset to an entry in assets or shapes. Parent transforms apply translation and rotation, while dimensions only resize the individual shape. Set dimensions as full XYZ extents, position as XYZ coordinates and optional rotation as XYZ Euler angles in degrees. Cylinder and cone axes are Z. Edit merges by part name. A null part removes it. Generated instances are controlled by generator parameters. Use replace to change generators or remove materials or lights.

For continuous rounded or branching geometry, use the [blend shape](docs/MODELING.md#smooth-unions) with overlapping tapered strokes. The [sea fan](examples/coral.json) demonstrates one connected mesh. Keep parts separate when they move independently.

Use [fuse_parts](docs/MODELING.md#mesh-fusion) on closed static parts to bake a shared surface into a new revision. Preserve the base for revisions to individual parts. Review `components` and the returned topology audit. See [Gesture](examples/fuse-gesture.ts).

For a suspected missing face, inspect `audit_meshes` with `boundaries:true`. Preview [capBoundaries](docs/ASSETS.md#closing-open-mesh-boundaries) only on intended planar convex holes.

For indexed meshes, use [Loop subdivision](docs/MODELING.md#loop-subdivision) to smooth the silhouette while keeping the control mesh editable. Inspect final geometry with `audit_meshes` and `evaluated:true`.

Use [surface_gap](docs/MODELING.md#measure-the-gap-between-surfaces) to measure whether named mesh surfaces meet. For static assembly, preview a smaller gap using `targetGap`. Zero can also mean intersection. Use [audit_gaps](docs/MODELING.md#audit-gaps-during-motion) for multiple pairs, motion samples or game replay ticks.

### Code changes

Keep business logic in the shared command layer. Declare schemas once and derive TypeScript types. Keep generator logic out of the renderer and viewer. Keep agent decisions outside the engine. Never hand-edit the SQLite store. Update docs/STATUS.md and relevant decisions when behavior changes.

```sh
npm run build
npm test
npm run verify
npm run review
```

The last command launches installed Chrome headlessly against the running local viewer with the color study loaded. Screenshots go to .local/review. The native render integration test starts a real MCP subprocess with an isolated temporary store. Use the native Metal or CPU renderer only. Do not launch Blender or import bpy.


## Command groups

- Author with inspect, generators, objects, import_obj, edit, replace, history and restore. The SDK in src/sdk.ts exposes the same command names as the CLI and MCP.
- For camera-visible gemstones in the Rust CPU host, compare `"sampler":"split"` against progressive at a fixed seed. Allow extra time for tracing both glass branches.
- For a quick Rust CPU preview, use `"sampler":"progressive","denoise":"guided"` with 4–16 samples in render or deliver. Recheck fine details without denoising.
- For a native still or lighting study, try [progressive sampling](docs/LIGHTING.md#ray-sampling) with 32 or 64 samples. Keep `sampleSeed` fixed when comparing materials or lighting.
- Review with render, optimize_lighting and renders. Temporary shots belong to their original revision. The renderer supports auto, metal and cpu. The default auto setting tries Metal on Apple silicon and reports fallback failures when the CPU takes over.
- Exchange models with export (GLB and JSON) and cad (STEP or STL). The ring exports as faceted surfaces.
- Use sample or render with `{"time":0.2,"freeze":true}` to inspect combined animation and rigid bodies. Physics owns the body pose, so keyframe attached decorations, cameras or lights. Review in Live 3D, export with `{"motion":{"fps":30}}` for animated GLB or use movie for MP4. See [motion review](docs/SHOT.md#reviewing-motion).
- Use [audit_game](docs/SANDBOX.md#check-visibility-across-a-replay) for visibility checks over a recording. Choose stride 1 for short obstructions. Check `audit.passed` and `audit.finalStatus` separately. The screenshot is taken at the first failure or the final sample.
- Use [observe_game](docs/SANDBOX.md#inspect-the-game-camera) for exact sandbox ticks in local Chrome. Inspect the object mask and blockers before changing the layout. Check camera clipping separately from occlusion. Pass `changes` for temporary edits.
- Use play to replay scripted inputs and package_game for an offline HTML file. See docs/GAME.md for controls, docs/SANDBOX.md for physics gameplay and docs/PREFABS.md for reusable parts.
- For measured planar sphere impacts, use [calibrate_impact](docs/PHYSICS.md#calibrate-a-sphere-impact) with independent fit and holdout trials. Inspect the errors before using any suggested edit.
- Run npm run physics:bench and the twin marble tests after physics changes. Keep the scene portable and compare solver changes with measured tests. See [parallel solver experiments](verification/README.md#parallel-solver-experiments) for independent reference cases and counterexample checks.

For character portraits try `optimize_lighting` with `strategy: "camera-fill"`, a normalized `region` around the face, `toneMapping: "filmic"` and `denoise: true`. Pass the returned changes and the same display options into `render`. See [render quality](docs/LIGHTING.md#render-quality) for sample budgets and tradeoffs.

For jewelry studies, call diamond_search with a pinned revision and pass its cuts and revision to diamond_lab. Review the offline HTML, then use replace with the selected scene only when a project change is intended. [Diamond Lab guide and measurement limits](docs/DIAMOND-LAB.md).

For [Drone Park](docs/DRONES.md), run npm run core:build before drone_simulate, drone_sweep or package_drone. Replay exported JSON through stdin. The flight course uses metres and simulation ticks at 120 Hz.

Before retrying a stale patch, call `review_edit` with the original base and inspect `diff`. See [revision review](docs/REVISIONS.md).

For a static product colorway or client revision, use [deliver_product](docs/MODELING.md#deliver-a-product-revision) with a pinned revision and temporary changes. Pass ground.requireContacts for feet or rims that must all touch. Inspect the delivered PNG and keep delivery.json for replay.
