# Character authoring

Use the shared builders in `src/characters` for anatomy. Keep proportions, pose, clothing, face and presentation in the model file. [Ringside](../examples/ringside-model.ts) builds two fighters with different poses from the same functions.

## Build a static arm

Call `character_arm` from the CLI, MCP or SDK. Use the revision from `inspect`, a fresh name and a material in the current project. This example assumes a project with a clay material such as [Twin wedges](../examples/mesh.json).

```ts
const { revision: base } = await studio.call('inspect', { select: [] })
const result = await studio.call('character_arm', {
  base, label: 'Reach', name: 'reach', material: 'clay',
  shoulder: [0, 0, 300], elbow: [0, 0, 0], wrist: [270, 0, 20],
  girth: 1, resolution: 80,
})
console.log(result.revision, result.components, result.audit.edges)
```

Coordinates are world XYZ in mm. Shoulder to elbow sets the scale. This stylized adult profile requires a forearm longer than 41/60 of the upper arm. Girth scales transverse dimensions. Resolution sets grid cells across the longest axis. A successful edit saves one part plus six source meshes and their placements in an editable fusion recipe. The fusion recipe stores the pose in `arm`. The command does not attach a hand or create a skeleton.

## Reach for a target

After running `npm run rigid:build`, continue the example with a wrist target and a pole point toward which the elbow bends. All positions are world mm.

```ts
const moved = await studio.call('character_reach', {
  base: result.revision, label: 'Extend', name: 'reach',
  target: [350, 40, 30], pole: [0, 0, -100],
})
console.log(moved.arm.elbow, moved.arm.wrist)
```

The Rust solver preserves the two segment lengths and shoulder. A pole on the reach axis cannot select a bend plane except at full extension or the inner reach limit. Coincident shoulder and target, unreachable targets and ambiguous poles fail before any write. A successful call regenerates the six source meshes and surface in one revision. It requires a standalone arm saved with landmarks. Manually changed geometry, shared input meshes or moved placements must be resolved first. Instances of the finished mesh share the pose. This is a static edit with no contact or joint-limit constraints.

For other two-link chains, call `solveTwoBone({root,target,pole,lengths:[upper,lower]}, wasmModule)` from the SDK to obtain only the joint point. Omit the WebAssembly module on a native host. The solver accepts any consistent linear unit.

## Animate a connected mesh

Run the [arm motion example](../examples/arm-motion.ts) from the studio directory with the native renderer, FFmpeg and Rust bindings installed.

```sh
npm run rigid:build
AGENTIC3D_HOME=$(mktemp -d) node --import tsx examples/arm-motion.ts /tmp/flex
```

The example writes an editable project, a 24 fps MP4 and a GLB with sampled morph targets at 12 fps. To animate the arm above, call `bind_arm` with its current revision, name and a label. The returned rig records the root, joint and tip in local millimetres relative to the mesh center. Parent transforms apply after skinning. Use the returned tip as the first wrist target. Animate `rigs.reach.target` and optionally `rigs.reach.pole` with vector keys. Keep every sampled pose reachable, including between keys. An invalid sample raises an error. For a straight bind pose, set a pole off the reach axis before bending. To switch back to static rebuilding, remove the tracks and set `rigs.reach` to null in an edit.

For other limbs or articulated objects, author a rig keyed by a top-level mesh part ID. The same asset can have several independent poses. Keep the mesh visual and attach it to a physics parent if needed. Sandbox replay, timeline sampling and GLB baking use the same positions. The SDK also offers `skinSampler(positions, dimensions, wasmModule)(rig)` for normalized mesh positions and dimensions in mm. The module argument is optional on desktop.

The Rust kernel solves the joint and blends two rotations around it. The blend plane bisects the two directed segments. The `blend` value sets its half-width in mm. Each sample starts from the original vertices and preserves triangle indices. A tight bend can crease or overlap on the inside. This technique does not simulate tissue, joint limits, self-contact or collision shapes. It supports one two-segment chain per mesh and has no independent twist control.

## Keep a hand or ankle in place

Set `rigs.NAME.targetSpace` to `world` and supply `target` in world millimetres. With a constant target, moving or rotating the parent bends the chain to keep its tip on that point. Animate the same target to move between holds. Root, joint, tip and pole remain mesh-local. Omit the field or choose `local` for the original behavior. The SDK sampler accepts the part's column-major world matrix as the second argument to the returned function for a world target.

The [weight shift example](../examples/planted.ts) has no leg keys. The character crouches and shifts sideways while the ankles stay inside stationary boots. The example measures the actual deformed end caps at 49 authored samples and checks the exported GLB with a separate player at 193 times. It writes the editable JSON, animated GLB and a 24 fps MP4.

```sh
npm run rigid:build
AGENTIC3D_HOME=$(mktemp -d) node --import tsx examples/planted.ts /tmp/planted
```

The shared Rust kernel resolves the point after parent placement and simulation. It rejects unreachable targets. For scenes with physics, world-space skin audits replay up to 60 seconds. [Tests](../tests/world-rig.test.ts) check a common trajectory on three limb proportions and check reach failures, random seeks, simulation, export and WebAssembly. A single anchored point leaves foot orientation unconstrained. The example has no balance controller, contact forces or self-collision. GLB playback interpolates baked samples, so verify drift between samples for each clip.

## Check local folding before export

Call `audit_skin` with a rig name and sample times in seconds. The first result uses the current blend width. Optional candidates are in local mm. Supply temporary changes to test a proposed animation without saving it.

```ts
const report = await studio.call('audit_skin', {
  name: 'arm', times: Array.from({ length: 49 }, (_, i) => i / 24),
  selfContact: true,
  blends: [80, 100, 120, 140, 160, 180],
})
```

The Rust kernel evaluates the determinant of the deformation Jacobian at each bind vertex. One means locally preserved volume, zero means collapse and a negative value means orientation reversal. Each result includes the minimum, maximum, worst time, zero-based vertex at the minimum and total number of nonpositive vertex samples across times. The command checks only the named rig in local space. World targets include simulated parent placement when physics is enabled. This command samples the authored timeline without game inputs. It accepts up to 600 times and 16 alternative widths within 50 million vertex samples.

Enable `selfContact` to check the actual deformed triangles as well. The [Rust kernel](../portable/rigid/src/self_contact.rs) groups triangles by bounding boxes, tests overlapping pairs on separating axes and counts collapsed triangles separately. The check accepts up to 10 million triangle samples per call and 20 million candidate pairs per pose. Results include `selfContact.failedSamples` and, on failure, the earliest sampled time, count of touching pairs, first pair of zero-based face indices in lexicographic order and collapsed triangle count. The face IDs index triples in the original mesh index buffer.

The contact check includes tangency and coplanar overlap. Pairs sharing any vertex index are skipped. Split seams can register contact if vertices coincide but have separate indices. This sampled test cannot detect all crossings between samples or establish clearance between separate objects. Use `audit_gaps` for those objects. For an indexed surface outside the rig system, use `selfContactSampler({positions, indices}, wasmModule)` from the SDK and pass successive position arrays to the returned function. The [planted example](../examples/planted.ts) does this on both exported legs at 193 playback times. Omit the module argument on desktop.

The returned `changes` can be passed to `edit` at the reported revision. Among candidates with positive minima and no failures of the requested contact check, the command minimizes the worst absolute deviation from one. Ties favor the current width, then input order. A null patch means the current width won or no width passed. Larger widths can spread bending farther along a limb. Inspect the silhouette before accepting. Positive samples cannot rule out intersections, folds inside triangles or failures between frames.

The arm example saves `audit.json` before applying the suggested edit. Its original width showed self-contact at 17 of 49 samples, first at 2/3 second. The recommended 180 mm width had no detected contact at those samples. At 12,702 vertices and 49 poses the original 59.56 mm width had 5,380 nonpositive samples. At 180 mm the count fell to zero with a minimum of about 0.451. The command measures local deformation of the continuous skinning map. It does not measure anatomical accuracy.

## Assemble a torso and limbs

Use the SDK for a continuous upper body. Start with empty parts, assets and shapes dictionaries. Pass them to `characterSculpt` with a unique prefix, an optional origin in mm, scale in mm per local unit and optional X mirroring. Use `space` for local frames with yaw, pitch and roll in radians.

- `sculptTorso` accepts body and neck frames, skin material, breadth and definition. It returns four part IDs.
- `sculptArm` accepts local shoulder, elbow and wrist points with a nominal upper arm length of 60. It returns six IDs and upper and distal frames for details or cuffs. Positive wristInset shortens the surface under clothing.
- `characterSkin` takes a scene and groups of up to 16 closed parts each. Set smooth in mm. Combine both arms and the torso in one group. Keep accessories separate. Disjoint results and degenerate triangles fail construction. Inspect tight bends visually because nearby surfaces can merge unintentionally.

These are TypeScript authoring tools. Fusion samples a static surface and retains the construction geometry. It does not simulate muscle movement or provide live skeletal skinning.

Run `node --import tsx examples/ringside.ts` to rebuild the offline example. Run `node --import tsx --test tests/characters.test.ts` to check a separate pose, mirroring, persistence and invalid edits.

For swept locks or curls use [guided strand bundles](MODELING.md#guided-strand-bundles). Follow the head with a parent transform. The [portrait study](../benchmarks/faceoff/hair.ts) shows how to derive guide curves from authored geometry.
