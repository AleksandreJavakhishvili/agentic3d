# Character authoring

Use the shared builders in `src/characters` for anatomy. Keep proportions, pose, clothing, face and presentation in the model file. [Ringside](../examples/ringside-model.ts) builds two fighters with different poses from the same functions.

## Attach existing parts

Use `bind_parts` to make rigid details follow a parent. The command reads the authored rest transforms, converts them into the new parent's frame and checks world-space vertex drift before proposing an edit.

```ts
const { revision } = await studio.call('inspect', { select: [] })
const proposal = await studio.call('bind_parts', {
  revision, parent: 'head', children: ['hat', 'visor', 'badge'],
})
await studio.call('edit', { base: revision, label: 'Attach hat', changes: proposal.changes })
```

Use `parent: null` to detach into world space. The SDK offers `bindParts(evaluate(scene), { parent, children })`. Each selected part becomes a direct child. To keep a nested group intact, select its root alone. A batch accepts up to 256 authored parts and rejects cycles, direct child transform tracks and rest drift above 0.000001 mm. Parent dimensions affect its own mesh only. Changing the parent changes the inherited motion. The check covers the selected parts at rest, so verify the final animation separately.

The [Pip head turn](../benchmarks/pip/README.md#head-turn-and-support-benchmark) checks 61 attachments during GLB playback and tests timing corrections against a grip limit.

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

The Rust kernel solves the joint and blends two rotations around it. The blend plane bisects the two directed segments. The `blend` value sets its half-width in mm. Each sample starts from the original vertices and preserves triangle indices. A tight bend can crease or overlap on the inside. This technique does not simulate tissue, joint limits, self-contact or collision shapes. It supports one two-segment chain per mesh. An optional end rotation controls the hand, foot or attached tool.

## Keep a hand or ankle in place

Set `rigs.NAME.targetSpace` to `world` and supply `target` in world millimetres. With a constant target, moving or rotating the parent bends the chain to keep its tip on that point. Animate the same target to move between holds. Root, joint, tip and pole remain mesh-local. Omit the field or choose `local` for the original behavior. The SDK sampler accepts the part's column-major world matrix as the second argument to the returned function for a world target.

For a flat planted foot set `tipRotation: [0, 0, 0]` with `targetSpace: "world"` on a mesh authored with its sole in the XY plane. The rotation specifies where the bind mesh axes point, using XYZ Euler degrees in the same space as the target. Key `rigs.NAME.tipRotation` to tilt or turn the end. Omit the field or set it to null to let the lower segment determine the orientation. A rotation track takes precedence over a static setting.

`tipBlend` is the distance over which the lower segment transitions to the end rotation in local mm, measured back from the tip along the bind bisector. The default is half the lower segment's projection on that axis. A custom length must be positive and shorter than that projection. The solver limits the joint blend to the remaining distance. Points at and beyond the tip plane move rigidly around the target. Sharp rotations can crease the transition. Check `audit_skin` with `selfContact: true` and review the silhouette, particularly near a half turn where the shortest rotation can change direction.

The [weight shift example](../examples/planted.ts) has no leg keys. The character crouches and shifts sideways. Both boots and soles inherit the torso motion and use the same rig landmarks as the legs. The example measures both ankle caps and 28 sole rim vertices per foot at 49 times. With position alone the maximum error was 57.987 mm. With orientation enabled it was below 0.000001 mm. An independent GLB player measured less than 0.000004 mm at 193 times including between baked samples. The example writes editable JSON, animated GLB, a 24 fps MP4 and support reports in HTML and JSON.

```sh
npm run rigid:build
AGENTIC3D_HOME=$(mktemp -d) node --import tsx examples/planted.ts /tmp/planted
```

The shared Rust kernel resolves the point after parent placement and simulation. It rejects unreachable targets. For scenes with physics, world-space skin audits replay up to 60 seconds. [Tests](../tests/world-rig.test.ts) check a common trajectory on three limb proportions and check reach failures, random seeks, simulation, export and WebAssembly. The example uses `audit_support` to estimate reactions from six illustrative upper-body point masses totaling 3.6 kg and a static friction coefficient of 0.6. The estimated load stayed at least 15.18 mm inside the footprint over 47 interior samples. This check omits leg mass, spin inertia and actuator limits. The motion is prescribed and the audit does not control balance. GLB playback interpolates baked samples, so verify drift between samples for each clip.

## Correct a balance error across a clip

Use `balance_motion` when a single animated root carries the loads, and the supports should keep their authored world trajectories. Pass the same sampling and load model as `audit_support`. The command requires at least two times, or three for inertial estimation. It previews the correction without writing history. For the [weight shift example](../examples/planted.ts), add 24 mm to each body Y key to reproduce a posture that tips under the assumed loads.

```ts
const fit = await studio.call('balance_motion', {
  revision, root: 'body', maxShiftMm: 25, minMargin: 5,
  times: Array.from({length: 49}, (_, i) => i / 24),
  objects: ['left_sole', 'right_sole'], planeZ: 0,
  loads: [
    {object: 'body', kg: 2}, {object: 'head', kg: 1},
    {object: 'leftArm', kg: 0.2}, {object: 'leftHand', kg: 0.1},
    {object: 'rightArm', kg: 0.2}, {object: 'rightHand', kg: 0.1}
  ],
  inertial: {gravityMmS2: [0, 0, -9810], staticFriction: 0.6}
})
if (fit.status === 'corrected') {
  await studio.call('edit', {
    base: fit.revision, label: 'Center the load', changes: fit.changes
  })
}
```

Rust intersects each support polygon inset by the requested margin and translated by the negative projected load. The nearest point to zero gives the smallest shared XY offset under the rigid load translation assumption. A constant offset preserves vertical motion, timing and root acceleration. The engine evaluates the proposed animation again, including reach, friction if requested, and the world positions of all named support vertices. More than 0.000001 mm of change at any sampled time, including inertial endpoints, disqualifies the correction. Select rigid soles rather than the whole deforming leg. The input budget is 256 hull vertices per sample and six million support coordinate values including per-instance counts.

Only `corrected` returns changes. A clip may already be `balanced`, exceed the distance `limit`, lack compression or area (`missingSupport`), or have no common translation (`infeasible`). A zero shift with other failures returns `unchanged`. Failed rechecks return `movedSupport` or `rejected`. Unreachable rigs raise a pose error. Use `audit_support` on the candidate changes for a review or friction proof. Inspect skin and inter-object contacts separately. This is an offline correction for sampled, prescribed motion. Dynamic recovery steps and stability between samples remain open.

In the example, 22 of 47 interior samples failed initially. A −13.810715 mm Y shift raised the worst estimated margin from −8.810715 mm to 5 mm. All 47 passed. Compare `offset.mp4` and `corrected.mp4` from the same side camera, or inspect the load paths in the corresponding offline HTML reports. The example also exports `correction.json` and `corrected.glb`.

### Fit a sway that crosses opposite edges

Set `mode: 'keys'` on the same command to adjust each position key. Use `refineStep` in seconds to check a second grid that includes every original sample and subdivides the gaps. For a 24 fps input use `refineStep: 1 / 240` to check ten subdivisions per interval. Each grid supports up to 600 times. The two grids share the support coordinate budget. With physics enabled, samples must align to simulation ticks.

The solver fits the finer grid when that audit fails, otherwise the original grid. Both rechecks must pass before the tool offers changes. Inspect `refinedBefore` and `refinedAfter` alongside the original reports. If the coarse grid passes and the finer grid fails, the tool still attempts a repair. The default mode remains `constant`.

The [Rust solver](../portable/rigid/src/support/keyframes.rs) uses Dykstra's algorithm to seek the smallest sum of squared XY offsets over independent keys. Each key is constrained to a disk of radius `maxShiftMm`. The first and last offsets of a loop share one variable, preserving the original difference across the seam. Key times, heights, interpolation and other tracks stay fixed. The result includes `keyShifts` in time order. A bounded iteration budget can return `unresolved` even if a solution exists.

For inertial estimates the pressure center shifts by `d − M h d″ / (1000 N)` where d is the interpolated XY shift in mm, M is total mass in kg, h is mass-weighted height above the plane in mm and N is vertical reaction in newtons. Each acceleration uses the neighboring sample intervals, which may differ. This assumes every load translates with the root. The candidate replay separately checks reach and requested friction conditions. The optimizer does not solve for grip, torque limits or new foot placements.

The planted example also exercises two opposing excursions at 0.5 and 1.5 seconds. A constant shift was infeasible. Compare `sway.mp4` to `centered.mp4` and inspect `key-correction.json` for the actual edits. The original had 18 failing samples at 24 Hz and 194 at 240 Hz. The corrected motion passed all 47 and 479 interior samples respectively. The worst estimated margins were 5.52 and 5.00 mm. A fit using only 96 Hz missed two violations at 240 Hz, so sample at the intended playback rate and recheck at a finer interval. These estimates depend on the sample spacing and chosen mass model. A separate GLB player measured a maximum ankle and sole error below 0.000005 mm across 193 playback times for the corrected sway. That playback check covers drift and self-contact within each rigged mesh. The support audit runs on the authored motion. Append `--no-movies` to the example command to reproduce the numerical checks and GLBs without rendering video.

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

## Rigid attachments during GLB playback

Animated rigid assemblies export a scale-free pivot for each parent with attached rigid parts. A face, handle or wheel hub follows its parent between baked samples without inheriting the parent's mesh dimensions. Read world transforms through the GLB hierarchy when verifying a delivery. Animation channels may target a pivot above the named mesh. Physics scenes, game replays and deforming attachments retain their absolute bake paths. See the [matched character benchmark](../benchmarks/sway/README.md) for independent playback measurements.

## Verify exported joint motion

Use `audit_motion` with a saved revision or temporary changes. It bakes an animated GLB in memory and reads the result back without writing project history. Use the same `motion`, `shot`, `aspect` and simulation or replay settings for delivery. Compare the SHA-256 digest with your delivered bytes. To inspect a GLB directly use the SDK with a trusted, self-contained file.

```ts
import { auditGlbMotion } from './src/sdk.js'
import { readFileSync } from 'node:fs'

const checks = {
  chains: [
    ['leftHip', 'leftThigh', 'leftKnee', 'leftShin', 'leftAnkle'],
    ['rightHip', 'rightThigh', 'rightKnee', 'rightShin', 'rightAnkle'],
  ],
  planted: ['leftSole', 'rightSole'],
  loop: ['body', 'head'],
  toleranceMm: 0.5,
  substeps: 10,
}
const preview = await studio.call('audit_motion', { revision, motion: { fps: 24 }, shot: false, ...checks })
const delivery = await auditGlbMotion(readFileSync('result.glb'), checks)
if (!delivery.passed || delivery.sha256 !== preview.sha256) throw Error('Check delivered motion')
```

The SDK also accepts a rigid WebAssembly module as its third argument. Both bindings use Rust to interpolate local translation, quaternion rotation and scale through the parent hierarchy. Each interval in the union of animation key times receives the requested number of subdivisions. Ten subdivisions of evenly spaced 24 Hz keys give 240 Hz playback checks. Results include peak error, worst time, number of violations and first failing time in seconds per rule.

- Chains alternate joint and link names. Joints are centers of indexed local bounds. A link uses the centers of opposite faces along its longest scaled local axis at the first pose. The end assignment is fixed after that pose. Choose rigid members with clear long axes and joints at those endpoints.
- Planted checks bound motion of the entire rigid mesh using displacement of the eight local bounds corners from the first pose. Loop checks compare those corners only at the two endpoints. The corner bound may overestimate the motion of curved shapes.
- Supply one animation and uniquely named rigid meshes with one or more indexed triangle primitives. Selected transforms support LINEAR and STEP. Skinned or morphing parts, zero-scale hiding and cubic curves are outside this audit. Use `audit_skin` for authored mesh deformation. The tool checks sampled geometry, without establishing stability, collision freedom or exact continuous-time contact.

See the [matched revision](../benchmarks/sway/revision/README.md) and [negative controls](../tests/playback-audit.test.ts) for working examples.

## Animate rigid two-link chains

Use `animate_chains` to follow independent, animated joint centers with two rigid links. A folding actuator and a robot leg use the same command. In the [sway example](../benchmarks/sway/chains.mjs), five new body keys drive both hips while the ankle centers remain stationary. The solver retains the existing head turn.

```ts
const request = {
  base: revision, label: 'Deeper left squat', fps: 24,
  tracks: [{
    target: 'parts.body.position', interpolation: 'smootherstep',
    keys: [
      { time: 0, value: [0, 0, 200] },
      { time: 0.5, value: [-36, 12, 146] },
      { time: 1, value: [0, 0, 200] },
      { time: 1.5, value: [24, 12, 170] },
      { time: 2, value: [0, 0, 200] },
    ],
  }],
  chains: [
    { parts: ['leftHip','leftThigh','leftKnee','leftShin','leftAnkle'], bend: [0,-1,0] },
    { parts: ['rightHip','rightThigh','rightKnee','rightShin','rightAnkle'], bend: [0,-1,0] },
  ],
  planted: ['leftSole','rightSole'], loop: ['body','head'], toleranceMm: 0.5,
} satisfies import('../src/sdk.js').Input<'animate_chains'>
const preview = await studio.call('animate_chains', request)
if (preview.audit.passed) {
  const saved = await studio.call('animate_chains', { ...request, preview: false })
  console.log(saved.revision, saved.committed)
}
```

The default is preview. Set `preview: false` for a single revision-checked call that writes only on passing playback. The SDK function `animateChains(scene, options, wasmModule?)` takes the same motion options without base, label or preview. It returns the complete animation in `changes`, even for a failed playback audit. Check `audit.passed` before applying changes. Export with the same fps and `shot: false` to reproduce the digest. Use `tracks` to replace selected inputs on an existing animation, `animation` to supply a complete source clip, or omit both to solve the existing clip. Rerun after revising the endpoints. The result consists of editable tracks with no persistent solver dependency.

Each chain names five distinct parts in order. Root and tip positions come from the sampled placement hierarchy. Rust infers the length of each centered, axis-aligned link from its largest authored dimension. Orient the links along the segments at rest to establish axial twist. The bend vector points in a world direction, unlike the pole point used by `solveTwoBone`. At each sample Rust solves the joint position and two link poses, then removes parent transforms before writing local keys. Existing tracks for those five channels are replaced. Use centered rigid geometry with matching bounds and dimensions. The GLB audit checks the encoded geometry independently.

Driven links and middle joints can have independently animated parents, including parents with nonuniform dimensions. They cannot drive another chain input or output. The authoring command excludes physics scenes and deforming chain members. Unreachable or ambiguous samples raise an error with the middle joint and time. The default playback audit checks ten subdivisions per baked interval. A coarse bake can miss a target or exceed a joint tolerance between keys. Use a frame rate that samples intended key times and review the resulting motion. The audit checks link endpoints and requested planted or loop conditions. It does not check collisions, joint limits or dynamic stability.

Run `node --import tsx benchmarks/sway/chains.mjs /tmp/sway.glb` from studio after building the rigid bindings. [Tests](../tests/chain-motion.test.ts) cover unequal link lengths, a rotating parent, the two runtime bindings and history protection.

## Check landings and moving contacts

Use `contacts` to hold a mesh still for part of a clip. Give each stance its own interval. A new interval captures a new reference transform. Use `waypoints` to verify where a part lands. Both options work with `animate_chains`, `audit_motion` and the corresponding SDK methods.

```js
const result = await auditGlbMotion(readFileSync('benchmarks/sway/walk.glb'), {
  contacts: [
    { object: 'leftSole', start: 0, end: 1/12, ground: true },
    { object: 'leftSole', start: 5/12, end: 13/12, ground: true },
    { object: 'leftSole', start: 17/12, end: 2, ground: true },
  ],
  waypoints: [
    { object: 'leftSole', time: 0.25, centerMm: [-44, -40, 21] },
    { object: 'leftSole', time: 2, centerMm: [-44, -170, 5] },
  ],
  toleranceMm: 0.1,
})
```

Times are seconds rounded to glTF float precision. The sample grid subdivides the union of clip keys, inclusive interval boundaries and waypoint times. Contact error bounds the displacement of all eight corners from the start of that interval. With `ground: true`, error also includes the distance of the lowest bounds point from the floor during stance. A separate floor check measures penetration across the whole clip, including swing. This uses a flat floor at authoring Z = 0 (glTF Y = 0). Rotating or curved soles can have empty space at their bounds corners. For a held tool or a hand on a fixed rail, omit `ground`.

Waypoints measure Euclidean distance to the transformed local bounds center in authoring millimetres, Z up. They can detect a part holding still at the wrong location. Each waypoint and each interval uses one check, plus one per distinct grounded mesh. The combined limit is 256 checks. The [walking example](../benchmarks/sway/walk.mjs) also verifies the exported soles at the vertex level using independent Three.js playback.

### Adjust gesture amplitude

Use `fit_excursion` through the command interface or call the SDK directly. This [same-character trial](../benchmarks/encore/gesture/README.md) asks for 54% of the earlier vertical travel with a tolerance of 1.5 percentage points.

```ts
const fit = await fitExcursion(scene, {
  object: 'tip',
  controls: ['parts.armR.rotation', 'parts.elbowR.rotation', 'parts.handR.rotation'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio: 0.54,
  tolerance: 0.015,
  motion: { fps: 60 },
  geometry: { planted: ['shoe_L', 'shoe_R'], loop: ['baton', 'head'] },
  interchange: { metalFactor: 0.64, clipName: 'Allegretto', namedMeshes: ['shoe_L', 'shoe_R', 'baton'] },
})
```

The default point is the local bounds center and the default axis is world Z. Supply the source export settings to preserve GLB overrides. Rust scales interior position or unwrapped rotation keys relative to the straight line between the two fixed endpoint values. A smooth taper covers 15% of each edge by default. Both anchors and at least one interior key must exist on each continuous control. Use disjoint windows on an authored clip before retiming. Step and B-spline tracks are unsupported.

The SDK measures each exported candidate, including optional geometry and visibility checks. It tries up to eight gains by default, at most sixteen. A miss within the budget does not prove impossibility. Inspect `trials`, then use `changes` and `options` to reproduce a passing edit. The command takes `base` and `label`, previews by default and saves only a changed passing result with `preview: false`. Sampling can miss extrema between frames.

### Read travel and retry a tapered edit

Read `fit.summary.rangesMm.reference` and `fit.summary.rangesMm.window` for the selected center or vertex. Each contains `{x, y, z}` in world millimetres. Each range is the sampled maximum minus the minimum on that axis. The extrema can occur at different times. The selected `axis` still controls the fitted ratio. Individual excursion rows from `auditGlbMotion` also provide `rangesMm`, alongside the selected `excursionMm`. Rebuild the native and WebAssembly modules with `npm run rigid:build` to use playback v2.

A fade can match the peak travel while missing the requested intermediate positions. Use `fade: 0` when uniform scaling is required. If tapering is preferred but optional, set `retryWithoutFade: true` with a pose or center comparison. On a failed comparison overlapping the edit, the fitter can retry a non-unit gain with zero fade. Remaining probes use zero fade. The retry counts toward `maxAttempts` and must satisfy the same checks. A failed fit returns no delivery or revision. Inspect each trial’s `fade` or the selected `summary.fade`. See the [two recovery examples](../benchmarks/reports/README.md#recovering-from-a-rejected-edit).

### Allow a longer motion after a support failure

To keep the duration fixed while refining a smooth edit, set `smooth: true`, `motion: { fps: 72 }`, `maxBakeFps: 192` and `maxAttempts: 8` with inertial support checks. Omit `timeScales`. On a 24 fps source, a support failure unlocks 96, 120, 144, 168 and 192 fps in order. The ceiling must allow at least one higher source-rate multiple. Every retry starts from the same solved keys and repeats all requested checks. An extra pose coinciding with a new regular key is included once. The [feeder example](../benchmarks/reports/README.md#checking-every-integer-rate) uses all eight attempts including the initial travel and fade probes. Inspect `summary.fps` and reuse the returned `options` for the accepted delivery.

For an authored clip with flexible timing, add `timeScales: [1.125, 1.25]` to `fit_excursion` or its SDK equivalent alongside inertial `support`. Omit it to keep timing fixed. A candidate that fails support can retry the same gain at increasing duration factors. The engine starts each retry from the same edited tracks. If both retry modes are enabled, higher rates run first at original speed. Timing retries use the starting bake rate. All gains, fade retries, bake rates and timing retries share `maxAttempts`. It returns the first passing candidate. The scene must use the full authored duration without a simulation clock. Keep the longest clip within 60 seconds and at most 600 samples per requested support rate.

The bake fps and observation rates stay fixed. The engine remaps contacts, excursion windows, waypoints and additional bake keys. It checks any requested comparisons at matching reference phases. Use `fit.summary.timeScale ?? 1` for the selected factor and `fit.options` for re-export. Support observations use playback seconds. Sampling phase can affect finite-difference acceleration. The [robot timing example](../benchmarks/reports/timing/README.md) tests extra observation rates and reproduces a failure missed by a sparse grid.

### Keep linked limbs attached during a revision

For a planted character or mechanical linkage, add `solve` to `fitExcursion` or `fit_excursion`. Use `fade: 0` for a uniform correction. In the [robot example](../benchmarks/sway/reduction/solve.mjs) one body track drives two legs.

```ts
solve: [
  { parts: ['leftHip', 'leftThigh', 'leftKnee', 'leftShin', 'leftAnkle'], bend: [0, -1, 0] },
  { parts: ['rightHip', 'rightThigh', 'rightKnee', 'rightShin', 'rightAnkle'], bend: [0, -1, 0] },
]
```

List joint, link, joint, link, joint in order. Give the bend direction in world axes. The solver follows the two endpoints, writes the middle position and both links' positions and rotations, then checks every solved chain in exported playback. Use `geometry.planted` to require fixed feet. Additional `geometry.chains` entries are checked only. An unreachable candidate records its joint and sample time in `trials`.

Each driven track must already have linear keys at both window boundaries. Align those times to the bake rate with at least one interior sample. The solver preserves both anchor poses and keys outside the window. Exclude driven channels from `controls`. Use `animateChains` first for a new linkage without keys. To require sampled physical support as well, pass the same `support` object as `optimizeMotion`, including `rates`, support objects, load estimates and inertial settings. Every requested rate must pass on the full clip. Inspect `trials[].observations` for the first failing time, count and minimum margin at each rate. A failure before the edit window may require revisiting the source. See the [multi-rate example](../benchmarks/sway/reduction/README.md#physical-support-follow-up).

### Compare a revision with its source

Use the same requirements to evaluate exported files or reject a proposed edit before saving.

```js
const compare = {
  checks: [
    { objects: ['body', 'head'], end: 1 },
    { objects: ['body'], start: 1, gain: 0.65 },
    { objects: ['head'], mode: 'basis' },
  ],
}
const report = await compareGlbMotion(originalBytes, revisedBytes, compare)
```

The first rule preserves both poses through second one. The second expects 65% of the body's original world displacement from its original center at second one, preserving its rotation and size. The third allows the head to translate freely. Default mode `pose` checks local bounds corners in world space. Use `center` for position alone or `basis` for corner offsets from the center. Gain defaults to 1 and applies only to position. Windows default to the full clip and include both endpoints. Default tolerance is 0.01 mm.

Pass `compare` into `fitExcursion` to reject failing candidates. For saved projects use the read-only `compare_motion` command with `referenceRevision`, `referenceMotion`, `motion` and the comparison fields at top level. Delivery defaults to the current revision. Optional `revision` and `changes` select and preview a different delivery. Inspect each result's first failure, worst time and peak error alongside the two file hashes.

When an agent already has the original file, use the SDK to check against those exact bytes and obtain the accepted delivery directly.

```js
const fit = await fitExcursionGlb(scene, { ...settings, referenceGlb: originalBytes, compare })
if (fit.bytes) await writeFile('revision.glb', fit.bytes)
```

The supplied file defines the comparison grid and expected poses. The editable scene still supplies the controls and reference excursion. Omit `referenceGlb` to regenerate the comparison file from the scene. A passing result includes `audit` and `bytes` even when the scene already meets the request. Both fields are null on a failed fit. The regular revision command keeps the binary out of agent responses.

For agent responses, print `fit.summary` or call `motionSummary(report)` on a playback audit or comparison. Set `summaryOnly: true` on `fit_excursion`, `audit_motion` or `compare_motion` to return a summary with the detailed trials or results array empty. This leaves validation and commit behavior unchanged.

Each group reports its rule count and largest error in mm. Bend and projection groups also include the minimum measured distance. Failed groups identify the first failing object and time in seconds, which can differ from the largest error when tolerances vary. Sample counts refer to the full grid. Individual windows can cover fewer times. A rejected fit summarizes the closest measured ratio, with ties going to the attempt that reached the latest verification stage, then to the earlier attempt. Only checks reached by that attempt appear. Use detailed results for individual windows and excursion distances.

Both files need matching named indexed rigid meshes with corresponding local axes. By default their positive durations must match. For a uniformly retimed export, pass `timeScale` to `compareGlbMotion` or `compare_motion` with the expected delivery duration divided by reference duration. The engine checks this ratio and maps corresponding phases using both GLB endpoints. Windows, worst times and first failures use reference seconds. Local timing changes require a different mapping. The default grid combines reference keys with every rule boundary. Set `grid: 'both'` to include added delivery keys and `substeps` up to 120 to subdivide each interval. Limits are 128 groups, 512 object windows, 256 objects, 4096 times and 76800 object-time pairs. Samples may miss changes between them. Matching bounds do not establish mesh or material identity. See the [mechanical example](../benchmarks/feeder/README.md).

### Check which way a joint bends

A connected linkage can still fold in the wrong direction. Pass `bends` to `audit_motion`, `auditGlbMotion` or `animate_chains`. For `fit_excursion` and `smooth_motion`, use `geometry.bends`.

```ts
const bends = [
  { joints: ['pin', 'hinge', 'slide'], direction: [0, 0, 1], minMm: 0 }
]
```

List root, middle and tip mesh names. Rust projects the requested world direction onto the plane perpendicular to the root-to-tip line, normalizes it and measures the middle joint’s signed offset from the line in millimetres. This works with unequal link lengths. The default zero minimum permits straight poses. Each result includes `minBendMm`, `worstTime`, failures and the largest shortfall. The shared `toleranceMm` applies. Coincident endpoints or a direction parallel to the line make the side undefined and invalidate the check. Include `chains` as well to verify attachment. This is a sampled geometry test.

### Fit and smooth in one revision

Set `smooth: true` on `fit_excursion` or `fitExcursion` when a higher output rate is needed. The [single-call example](../benchmarks/sway/repeat/generate.mjs) changes body displacement, re-solves the legs and smooths only those channels. The original head track is untouched.

The command infers a shared integer frame rate from the selected controls and driven joint tracks. They must be evenly keyed linear tracks spanning the clip. Choose a higher whole multiple in `motion.fps` and use the full clip with linear playback. The fit and chain solve run at the original key spacing. Rust then inserts poses across the clip, preserving original keys outside the edit window. This can change motion between reference keys. Use the default `smooth: false` to preserve the original interpolation outside the edit.

Read `trials[].referenceMm` and `trials[].travelMm` together. The reported ratio uses the two spans on that trial’s exported clip because extrema can occur between keys. A gain of one can still yield a revision when smoothing is requested. All requested constraints apply to the exported result. A support failure leaves history unchanged. The command never retries with weaker limits.

### Smooth motion through fixed poses

Use `smooth_motion` or SDK `smoothMotion` to insert intermediate poses on uniformly keyed part position and rotation tracks. For example, after a successful 24 fps gesture fit, check a 72 fps delivery using the same support and geometry requirements.

```ts
const revised = { ...scene, ...fit.changes }
const result = await smoothMotion(revised, { fps: 72, geometry, support })
if (result.changes && result.selected) {
  const bytes = await glb(evaluate({ ...revised, ...result.changes }), result.selected.options)
}
```

Supply at least one of `geometry`, `support`, `gaps` or `selfContact` as for `optimizeMotion`. The command takes `base` and `label`. Preview is the default. Set `preview: false` to save only a passing candidate. A failed check returns diagnostics without editable changes.

Choose `controls` explicitly to leave other tracks alone. The default selects part positions and rotations with three or more keys. Selected tracks must be linear, uniformly spaced over the full clip, and use unwrapped Euler increments up to 180 degrees. The output rate must be a higher whole multiple of each selected rate, up to 240 fps, 1,024 keys per track and 16,384 keys total. Apply before retiming or simulation.

Rust evaluates a periodic cubic for loops with equal endpoint values and a natural cubic for open tracks. Each original key remains exact. Curves can overshoot between keys and independently interpolated joints may separate. Check clearance and limb connections as well as support. The output uses ordinary linear keys so the result remains portable. See the [robot experiment](../benchmarks/sway/reduction/README.md#smoothing-through-the-original-keys).

### Check travel and camera angle

Use these rules in `audit_motion`, `auditGlbMotion` or the geometry settings of `optimize_motion`. The [conductor study](../benchmarks/encore/README.md) uses the same checks on two independent exports.

```ts
const checks = {
  excursions: [{ object: 'baton', vertex: 268, axis: 'z', start: 0, end: 1, minMm: 140, maxMm: 150 }],
  projections: [{ object: 'baton', vertices: [268, 106], view: [-0.72, -1.1, 0.313], minMm: 30 }],
  toleranceMm: 0.1,
}
```

Use `vertex: "center"` to track the transformed center of a rigid mesh’s local bounds. Vertices are zero-based positions in primitive order, counting repeated positions at material boundaries. Recheck indices after remeshing. A travel rule reports `excursionMm`, the sampled maximum minus minimum along one world axis. Its result is evaluated once at the end of the inclusive interval. A projection rule reports `minProjectedMm` and the time of greatest foreshortening over the whole clip. Give the orthographic viewing direction in Z-up coordinates. Rust normalizes it and measures endpoint separation in the view plane. A large span may still be obscured or off screen. Both rules allow the shared millimetre tolerance.

### Locate blockers during playback

Use `audit_motion_visibility` on a project revision. Omit `cameras` to use the authored camera path at each sample. This follows the authoring camera even for an export without a camera. For a delivered GLB, supply candidate orthographic cameras explicitly. A camera span is the full vertical field in millimetres.

```ts
import { auditGlbVisibility } from './src/sdk.js'
const report = await auditGlbVisibility(bytes, {
  subjects: ['baton'],
  cameras: [480, -720].map(x => ({ eye: [x, -1100, 420], target: [0, 0, 107], span: 340 })),
  width: 320, height: 320, hz: 24, minPixels: 50, minFraction: 0.5,
})
const best = report.results[report.bestIndex]
console.log(best.passed, best.firstFailure, best.leastVisible, best.mostObscured)
```

The Rust depth buffer counts pixel centers covered by the union of selected meshes and those still visible after other geometry is drawn. Each observation reports the top three blocking mesh names by pixel count. A low projected area suggests foreshortening or framing. A low visible fraction indicates occlusion. Check individual parts separately when every part must remain visible.

- The fraction uses only in-frame coverage. No coverage yields zero. A selected triangle vertex outside the view or ahead of the near plane fails the clipping check unless `allowClipping` is true. Minimum visible pixels still apply.
- Cameras rank by fewest failed samples, then greatest minimum visible area, then highest minimum fraction. The first camera breaks ties. Inspect `passed` before accepting a recommendation. Set `timeline: true` for per-sample diagnostics.
- Supply one animation with uniquely named indexed mesh nodes. Rigid meshes can have multiple material primitives. Morph targets require one primitive per mesh. Bake skins before checking. All surfaces count as opaque and two-sided. The audit ignores lighting, transparency and lens blur. A changing camera supplied to the SDK uses the optional fourth argument, a callback returning a camera for each playback time in seconds.
- Sampling includes both endpoints and may miss brief occlusion. Choose a rate yielding 3–600 samples. A run permits up to 76,800 mesh poses, 256 million pixel samples and 100 million triangle submissions. Use the output SHA-256 to tie observations to a particular GLB.

The [conductor study](../benchmarks/encore/README.md#visibility-check-after-review) checks both runtimes on four deliveries.

### Balance during changes of stance

Use `fitBalance(scene, options)` from the SDK or `balance_motion` with a saved revision. For a walking rig, set `minContacts: 1` to allow either sole to lift. Include both support meshes in `objects`. The footprint comes from the sampled geometry. Set `mode: 'keys'` and give the root position track `interpolation: 'bspline'` with evenly spaced controls to vary the weight shift without forcing the root to stop at each control.

The evaluator and Rust optimizer share the same four control weights per pose. The solver revisits constraints with outstanding corrections between full sweeps, then requires a full sweep to converge. The travel limit applies to control offsets relative to the supplied spline. Changing interpolation can itself change the path. Compare with the original motion separately.

Fit the upper body before solving the legs. Pass the corrected animation into `animateChains`, then run the balance check again with the generated tracks. A root change can invalidate existing joint connections. The [two-rig example](../benchmarks/sway/walk.mjs) checks both support and exported geometry. Its inertial estimate applies to the authored motion. GLB playback uses linear interpolation between baked translations and can have different accelerations.

### Verify support in the exported GLB

Use `audit_glb_support` with the same revision, motion settings and shot options as the export. For existing GLB bytes, use `auditGlbSupport` from the SDK. The digest identifies the exact file tested. Include `support` on `animate_chains` to make a failing support check prevent a commit. Check the top-level `passed` flag for the combined result. The nested `audit` covers geometry and `support` covers sampled reactions.

```js
import { readFileSync } from 'node:fs'
import { auditGlbSupport } from './src/sdk.js'
import { fullBody, supportCheck } from './benchmarks/sway/loads.mjs'

const bytes = readFileSync('benchmarks/sway/dense.glb')
for (const hz of [48, 239, 240]) {
  const result = await auditGlbSupport(bytes, { ...supportCheck(fullBody, hz), summaryOnly: true })
  console.log(result.sha256, result.hz, result.passed, result.failures)
}
```

Rust samples GLB transforms and POSITION morph weights, then converts world positions to Z-up millimetres. Deforming supports and point loads share a budget of two million sampled vertices. Only rigid loads accept rotational inertia. The same support calculation used by `audit_support` receives the resulting meshes. Supply explicit positive masses in kg. Each mass follows the center of the object's local bounds. Choose an observation rate yielding 3–600 evenly spaced samples including endpoints. The reported rate accounts for rounding to a whole number of intervals. Acceleration and support checks use interior samples. The default rate is 120 Hz.

Compare more than one sampling rate, including one that falls between exported keys. Linear translation segments change velocity abruptly at knots, so pointwise acceleration estimates can depend strongly on the time grid. Motor limits remain unchecked. Spin inertia is optional. For a sticking foot, also check the contact window for drift. With difficult constraints the keyed balance solver can restart once from the current candidate, prioritizing feasibility over minimum travel. It still requires a full convergence sweep and independent support rechecks.

### Check a range of observation rates

Use `audit_support_rates` on a saved revision or `auditGlbSupportRates` on the exact delivery bytes. Use the same `rates` field in the support settings of `fit_excursion`, `optimize_motion` and `balance_export` to require every grid to pass before accepting the delivery.

For `fit_excursion` and `optimize_motion`, set top-level `retryFailedRateFirst: true` with a `support.rates` range to [reduce repeated work](../benchmarks/reports/README.md#checking-a-previous-failure-first). After a full sweep fails, the next candidate checks the failing rate with the lowest margin first, falling back to the earliest failure if the lowest margin passed. A repeat failure returns `rejectedAt` with the new measurement and omits the sweep totals. A passing probe counts toward the full sweep. The search remembers only a requested rate within this call. Use the default false for exhaustive rejection diagnostics or explicit rate lists.

```js
import { readFileSync } from 'node:fs'
import { auditGlbSupportRates } from './src/sdk.js'
import { fullBody, supportCheck } from './benchmarks/sway/loads.mjs'

const bytes = readFileSync('benchmarks/sway/dense.glb')
const { hz, ...checks } = supportCheck(fullBody, 24)
const result = await auditGlbSupportRates(bytes, {
  ...checks, rates: { fromHz: hz, toHz: 239 },
})
console.log(result.passed, result.summary)
```

Pass 1–12 distinct rates or integer endpoints from 1 through 1000 Hz inclusive. Each grid needs 3–600 input samples, including both endpoints. Rates rounding to the same number of intervals share a grid. The evaluator decodes once, resets motion history per grid, and reports the earliest failure in playback seconds separately from the lowest defined margin. A missing margin does not imply a pass. Check `passed` and `failedGrids`. Set `summaryOnly: false` on the standalone audit for a row per requested rate, including the effective `hz`.

For ranges, fit summaries expose `sweep` and optimizer candidates expose `supportSweep`. Trial observations retain at most the earliest failure and worst margin. Explicit lists retain the original per-rate observations. See the [two-model regression](../benchmarks/reports/README.md#checking-every-integer-rate) for a sparse check that missed a violation. This is a finite test of the encoded motion and supplied mass assumptions. It cannot establish continuous stability.

### Inspect individual support forces

Set `loadSharing: true` in `audit_support` (equilibrium or inertial), `audit_glb_support` or the SDK's `auditGlbSupport`. Set `review: true` to save an offline HTML scrubber. Click the load chart to select a sample. Colored rings mark the centers of pressure for the displayed split. Unloaded parts have no center of pressure.

```ts
const report = await auditGlbSupport(bytes, {
  objects: ['left_sole', 'right_sole'], minContacts: 1, planeZ: 0,
  loads: [{object: 'body', kg: 2}, {object: 'head', kg: 1}],
  inertial: {gravityMmS2: [0, 0, -9810]},
  hz: 96, loadSharing: true, review: true,
})
console.log(report.review, report.timeline[0].normalLoads)
```

Each feasible row reports `minN`, `maxN`, `exampleN` in newtons and `centerXY` in world millimetres for every selected support. The example forces together balance the normal demand and the two horizontal moments. Ranges apply individually. Choosing every maximum at once will generally violate force balance.

For a share s, let A be one contact hull and B the hull of all other contacts. The projected load must belong to the weighted sum s A + (1 − s) B. Rust intersects the resulting linear constraints along both polygons' edge normals and coordinate axes. A separate triangulation of the combined hull gives one consistent example, with coincident vertices shared equally. This choice depends on geometry. It cannot determine the actual pressure distribution without information about stiffness and deformation. These ranges exclude shear and yaw constraints. They are separate from the friction certificate.

`normalLoadStatus` is `feasible` for a successful split, `unsupported` for missing compression, penetration, inadequate area or an outside load, and `unresolved` for numerical or complexity limits. The last two return null loads. The optional diagnostic leaves the overall support verdict unchanged. The solver allows 512 total local hull vertices and limits their squared count times the number of supports to four million.

Run the planted example with `--no-movies` to generate `walk-loads.html` and `walk-playback.json`. The example independently sums the forces and moments at each sampled time. The horizontal support model omits leg masses. At the midpoint both feet touch and several load splits are possible.

### Check maximum normal forces

Set `normalLimitsN` on a source or GLB support audit to require a simultaneous split within the listed caps. This enables load sharing. Each key names a selected support and each value is a nonnegative limit in newtons. An omitted support can carry up to the entire normal load. The same option in the `support` block of `optimize_motion` or `balance_export` gates candidate selection.

```ts
const limited = await auditGlbSupport(bytes, {
  ...checks,
  normalLimitsN: {left_sole: 24, right_sole: 24},
  review: true,
})
const overloads = limited.timeline.filter(t => t.capacityStatus === 'overload')
```

Each limited support retains its original unconstrained force interval. Its `overload` field is `none`, `possible` or `unavoidable`. Use the row's `capacityStatus` for the combined check.

| Status | Normal force interpretation | Capacity check |
| --- | --- | --- |
| `within` | All admissible splits satisfy the caps | Pass |
| `conditional` | At least one split satisfies every cap, others may exceed one | Pass |
| `overload` | No split respects every cap at this load and moment | Fail |
| `unsupported` or `unresolved` | No supported load or the solver could not verify a split | Fail |

On a pass, `exampleN` and `centerXY` provide one simultaneous solution. On overload or an unresolved capacity search, any reported example is unconstrained. The review marks overload samples in orange along the top of the force chart. A conditional result gives no guarantee that a real mechanism will choose the displayed split. The ranges describe normal forces alone. The solver does not model spring stiffness.

With load sharing or force limits and a nonzero twist demand, the Rust solver searches for contact forces that simultaneously balance the load, shear and twist under a shared static friction coefficient. It runs on native and WebAssembly. For zero twist, shear can be distributed in proportion to normal force.

When this joint search runs, inspect `jointFriction`. A `feasible` result gives contact forces in `friction.contacts` grouped by `object`. The displayed per-support loads and centers come from those same forces. An `infeasible` result with feasible normal caps triggers `limitedFriction`. An `unresolved` result means the numerical search could not decide. The solver uses a normalized tolerance of 1e-9. These results apply at sampled times. With `inertial.checkFriction`, look for the sample in `frictionProof.jointSamples` and require a verified proof. [Lean checks](MODELING.md#verify-friction-evidence-with-lean) cover both feasible force assignments and separation under the supplied limits.

Rust constructs the set of attainable centers of pressure by querying extreme points. For each direction it ranks each patch's furthest vertex, allocates the force in rank order up to each limit, then adds the resulting center to a convex hull. A convex combination that reproduces the load gives a candidate split. Rust checks each limit and the resultant force and moments. Insufficient total capacity or a separating direction establishes overload. Numerical stalls and the 128-query limit return unresolved.

The walking example exports `walk-limits.html` and `walk-limits.json` with deliberately low 24 N caps. All 118 single-support observations exceed the limits. All 73 double-support observations are conditional. These are synthetic test limits.

### Balance the delivered motion

Use `balance_export` through the CLI or MCP, or `balanceExport(scene, options)` in the SDK. This combines the keyed root solver with export and playback checks. It needs a full animation up to 60 seconds, explicit masses and a support plane. Supply an animated top-level root and a shift limit to allow position changes. Choose `minContacts: 1` when a second support lifts. Provide additional trajectory pins for strict end-contact requirements.

```ts
const preview = await studio.call('balance_export', {
  revision, root: 'body', maxShiftMm: 45,
  sourceHz: 48, refineStep: 1 / 96,
  candidates: [48], reservesMm: [3, 6],
  support: {
    objects: ['left_sole', 'right_sole'], planeZ: 0, minContacts: 1,
    minMargin: 3, rates: [24, 48, 96],
    loads: [{ object: 'body', kg: 2 }, { object: 'head', kg: 1 }],
    inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0.6 },
  },
})
```

Each attempt starts from the original root keys. The first uses the requested edge margin. Later attempts add each distinct reserve in ascending order to the source margin. All playback rates use the original threshold. Within the first successful attempt the smallest passing export wins. Inspect `attempts` for source failures before correction and per-rate playback evidence. A failed search returns no changes. A passing search can also have null changes if the original already passed. Apply any proposed changes with the original revision as the edit base and use `selected.options` to reproduce the GLB. Compare its hash with `selected.sha256`.

The [walking example](../examples/planted.ts) uses a B-spline body path and includes the arms and hands as additional point masses. Its nominal fit fails nine observations at 96 Hz. Adding 6 mm of source reserve yields a minimum playback margin of 4.23 mm at that rate. See `walk-balance.json` for the search and `walk-playback.json` for the resulting 96 Hz timeline. The contact preview in `walk-check.json` precedes balance correction. Independent playback rechecks the final sole positions. The example omits leg mass and joint torque limits. The sampled margins do not establish continuous physical stability.

### Correct timing with poses locked

Use `balance_export` with `timeScales: [1.25, 1.5, 2]` and omit `root`, `maxShiftMm` and `reservesMm` to allow timing changes alone. The search tries the original duration first, then each distinct multiplier in increasing order until one passes. It tries only the supplied factors. With root correction enabled, each duration gets its own margin retries. All durations must fit the 60-second clip and 600-sample audit limits. Retiming applies to authored tracks without a physics simulation clock.

The SDK helper `retimeAnimation(scene, factor)` scales the duration and every key time together. It accepts any positive factor within the animation format limits. For verified export, `balanceExport` also scales the start and end of every trajectory pin. Pin anchors, distance tolerances, sampling frequencies and load limits stay fixed. Read `selected.pins` for replay intervals, `selected.timeScale` and `selected.duration` for delivery timing, and `attempts` for the first failing source time, reasons and export results. The command leaves the project untouched until you apply the returned edit.

The walking example compresses a two-second walk to one second. The margin fails at 0.75 seconds. At 1.5 seconds the 48 fps bake passes the support checks but the first left sole point drifts 0.048 mm at landing. The 64 fps bake passes both stance intervals for each of 56 rim points within 0.001 mm and passes support at 24, 48 and 96 Hz. Inspect `walk-timing.json`, `retimed.json`, `retimed.glb` and `retimed.html` from the same example run. The checks cover sampled motion and the stated mass model.

### Slow one part of a movement

Add `timeWindow: { failureRadius: 0.125 }` to `balance_export` to center a slowdown on the first failed source support sample, including the refined grid. If the source passes, the first failed playback support sample across the nominal exports can supply the center. Without a support failure the automatic search has no time to target. Use `timeWindow: { start: 0.625, end: 0.875 }` to specify a window yourself. Times are in seconds on the current clip, and automatic windows stop at its endpoints.

Each factor in `timeScales` multiplies the window length. For example, `[1.125]` adds 31.25 ms to a 250 ms interval. A quintic easing curve applies the delay gradually, with zero added velocity and acceleration at the joins. Poses before the window keep their original time. Later poses move by a fixed delay. A narrow window can increase acceleration at its edges, so the entire clip still goes through the source and delivery checks. The search tries one window per invocation.

The SDK also accepts `retimeAnimation(scene, 1.125, { start: 0.625, end: 0.875 })`. Local edits preserve authored track times, including evenly spaced spline controls. The optional `animation.timing` stores the original duration and up to eight ordered delays. Each delay uses the clock produced by the preceding edit. Use `playbackTime(animation, key.time)` to locate an event and `sourceTime(animation, seconds)` to recover its authored time within a cycle. The GLB bakes the resulting motion.

The walking example compares that local correction with a uniform stretch to exactly the same 1.03125 seconds. Both use 64 and 96 fps candidates, the same support thresholds and 112 stance pins. The local 96 fps bake passes, while both uniform candidates miss contact tolerances. Inspect `local-timing.json`, `uniform-timing.json`, `local.json`, `local.glb` and `local.html` for the decisions and playback. This comparison tests one motion and those candidate rates.

### Check self-contact between exported keys

Use `audit_glb_self_contact` with `revision`, `motion`, `shot: false` and `objects` to check a fresh bake. To inspect an existing GLB through the SDK, call the checker directly.

```ts
const report = await auditGlbSelfContact(bytes, { objects: ['arm'], maxDepth: 12 })
```

Rust checks each LINEAR morph interval for triangle collapse and contact between faces with no shared vertex index. STEP uses only the held poses. A half-turn of the wrist can produce valid endpoints while the interpolated mesh flattens halfway through. The checker subdivides intervals when it cannot establish separation or rule out collapse. Choose a depth from 0 to 20, default 12.

Only `clear` passes. Inspect `interval`, face indices in `faces` and the measured time in `sample` when available. A `contact` or `collapse` witness can occur after the earliest failure. An `unresolved` result means the numerical search ran out of depth or work without clearing the interval. It does not establish a collision.

Use up to 128 distinct objects with one indexed triangle primitive each and invertible transforms throughout playback. The check covers rigid meshes and baked morphs. Bone animation needs baking first. Split seams with duplicate positions may register contact. Adjacent faces, pin drift and contact across objects need separate checks. The result applies to the encoded geometry and interpolation under floating-point arithmetic. Keep the source rig checks too.

Set `selfContact: { objects: ['arm'] }` on `optimize_motion` or `balance_export` to require this check. The limb router includes it for the routed limb, and `fit_contacts` checks the selected objects before and after correction. See the [arm export results](../benchmarks/arm-route/search.json).

### Select a motion export

Include [surface gap limits](MODELING.md#check-clearance-after-export) when attachments pass near other meshes. For example, `gaps: { continuous: true, hz: 96, pairs: [{ first: 'visor', second: 'collar', min: 0.2 }] }` checks for 0.2 mm of clearance on each candidate, including the motion between samples. Check the failing interval and nearest points before changing the pose. Use either `balance_export` or `optimize_motion`.

Use `optimize_motion` with a revision or call `optimizeMotion(frame, options)` from the SDK. Supply up to 16 distinct integer bake rates from 1 to 240 fps. The optimizer tests the encoded bytes for each rate. It returns the smallest passing file's size, SHA-256 and export options. Equal sizes favor the lower rate. If all fail, `selected` is null. The command leaves history untouched.

```js
const search = await optimizeMotion(frame, {
  candidates: [120, 180, 220, 240],
  geometry: { contacts, waypoints, chains, toleranceMm: 0.5 },
  support: {
    objects: ['leftSole', 'rightSole'], minContacts: 1, planeZ: 0, minMargin: 2,
    rates: [48, 120, 239, 240, 299], loads,
    inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0.6 }
  }
})
if (!search.selected) throw Error(JSON.stringify(search.results))
const bytes = await glb(frame, search.selected.options)
```

Combine any of the trajectory, geometry and support checks. Geometry uses `audit_motion` rules with arrays of part names for chains. Support uses `audit_glb_support` rules with an explicit list or inclusive integer range of observation rates in place of `hz`. The default skips the camera and lights. Set `shot: true` to include them. Check the same revision and changes when exporting. Sampling errors disqualify individual candidates. Invalid requests still raise errors. Specify waypoints for important movements that might disappear at low bake rates. The search only checks the supplied constraints and rates.

To include spin torque, supply a nine-number `inertiaKgMm2` on a load. Use a symmetric physical tensor about the local bounds center, column-major in the GLB mesh axes at actual size. Omission gives a point mass. The sampled transform must preserve scale and be free of shear. Rust sums shortest quaternion arcs through intervening keys and ancestors. A total of at least half a turn between observations is ambiguous and requires closer sampling. The bound can reject cancelling parent and child rotations. For authored scenes without physics the optimizer also checks rotation travel before baking. Delivered data alone cannot recover rotations already lost during export.

### Restore motion lost during export

Set `maxRefinements` on `optimize_motion` or `balance_export` to allow 1–8 extra source poses per candidate rate. The default is zero. Supply at least one of `trajectory`, `gaps` and `selfContact`. For example, compare the [Pip turn](../benchmarks/pip/README.md#head-turn-and-support-benchmark) ear and nose tracks with the following SDK call.

```js
const search = await optimizeMotion(frame, {
  candidates: [64, 80, 96],
  maxRefinements: 4,
  trajectory: {
    objects: ['ear_68', 'ear_86', 'buttonNose_105', 'crown_114'],
    toleranceMm: 0.15,
    hz: 180
  }
})
if (search.selected) console.log(search.selected.options.motion)
```

The optimizer tries the regular grids first. A retry first tries the self-contact witness time or the midpoint of an unresolved face interval. Otherwise it adds one time from a measured clearance violation, failed pin, velocity or acceleration failure, peak vertex error or unresolved clearance interval, in that priority order. For example, a missing swing apex uses the source peak height time. A foot dipping below the anchor uses the continuous violation time when available, then the sampled peak drop time. Rust reports these times as `riseTime` and `dropTime` separately from the largest overall displacement at `worstTime`. Source pin failures stop refinement because inserting keys cannot repair the reference.

Each retry samples the original source, bakes the entire clip and runs all requested checks again. Geometry and support remain acceptance checks. They do not trigger additional keys on their own. The results include failed attempts. Expect additional compute time. The optimizer selects the smallest passing file among those tried. A passing result only covers the specified checks.

Pass the returned options through unchanged to reproduce the selected GLB. The optional `motion.extraTimes` array adds times in seconds to the regular grid for every baked transform and morph channel. Direct exports accept up to 128 additional times inside the clip, all distinct at float32 precision. The authored scene stays unchanged.

### Compare source and exported motion

Use `audit_trajectory` with a saved revision to compare a proposed GLB against the source. Use `auditGlbTrajectory(frame, bytes, options)` to check an existing delivery. For an export search, supply `trajectory` on `optimize_motion` or `optimizeMotion`. The optimizer prepares the source poses once and evaluates every candidate against the same reference.

```ts
const trajectory = { objects: ['leftArm', 'leftHand'], hz: 240, toleranceMm: 0.1 }
const report = await studio.call('audit_trajectory', {
  revision, motion: { fps: 60 }, shot: false, ...trajectory,
})
const search = await studio.call('optimize_motion', {
  revision, candidates: [30, 60, 120, 240], trajectory,
})
```

Rust compares corresponding vertices in world millimetres, including inherited translation, rotation and scale. The report gives each object's worst time and vertex index, maximum error, number of failing poses and first failure. For example, the [wrist regression](../tests/trajectory.test.ts) passes a loop check at 4 fps despite losing an entire turn and return. The trajectory check finds a 7.07 mm error at 1/16 second.

Use matching mesh names, vertex ordering and duration. Supply the same simulation or replay settings as the export. The check covers rigid and deforming meshes visible throughout the clip. Rust blends POSITION morph deltas with LINEAR or STEP weights before applying the node transforms. This covers baked rig motion, cloth and dynamic fibers with consistent vertex order. Supply one indexed triangle primitive per selected object. Direct glTF skins and cubic interpolation are unsupported. The geometry rules in `audit_glb_motion` still require rigid objects. Trajectory comparison includes regular samples, both endpoints and authored key times outside sandbox replay. For a partial export set the same duration in seconds on the SDK comparison. Authored scenes without physics and the GLB player reject ambiguous half-turns between comparison samples. Increase the observation rate in that case. Some motion can still be missed between observations. Geometry checks for link gaps, contact and waypoint placement remain separate.

The comparison supports 128 objects, 4,096 times, 76,800 object poses and 64 million vertex samples per candidate. Deforming sources have a combined limit of two million vertex samples. The delivery allows 128 morph targets per mesh and two million target vertices across selected objects. Select just the affected parts when revising dense assets.

Run `node --import tsx --test tests/world-rig.test.ts` to reproduce the [moving parent example](../tests/world-rig.test.ts). At 32 Hz the 4 fps bake drifts 0.0414 mm. The optimizer chooses 16 fps at a 0.01 mm tolerance, with 0.00272 mm peak error. The test also compares the worst time and distance with Three.js playback for both interpolation modes. These figures measure export fidelity on a small rig. They do not measure anatomical realism.

### Check speed and acceleration

Use `kinematics: {}` in `audit_trajectory`, the trajectory input of `optimize_motion` or `balance_export`, or directly in `fit_contacts`. Start by measuring a reference clip. Set limits appropriate to its scale and intended movement. The following limits illustrate the API for a small animated part.

```ts
const trajectory = {
  objects: ['carriage'], hz: 96, toleranceMm: 0.2,
  kinematics: {
    maxSpeedMmS: 250, maxAccelerationMmS2: 5000,
    maxVelocityErrorMmS: 10, maxAccelerationErrorMmS2: 500,
  },
}
const report = await studio.call('audit_trajectory', {
  revision, ...trajectory, motion: { fps: 48 }, shot: false,
})
```

Rust measures all vertices in world space after deformation, up to one million per object. Each object's `kinematics` includes `velocityMmS` and `accelerationMmS2`. Each reports peak magnitude, time and vertex for `source`, `delivered` and their vector difference in `error`. Opposite directions at equal speed give a nonzero velocity error. Absolute limits apply to both clips. A source limit failure precludes local export retries. Delivery and error failures can guide `maxRefinements`.

With this option enabled the regular grid divides the clip into at least two equal intervals, rounding the requested interval count up. Use the reported effective `hz` to compare runs. Velocity uses successive positions and reports the interval end. Acceleration uses successive velocities and reports their shared boundary. Extra key and pin samples still count toward geometry and contact checks. They stay out of the differences to avoid artificial spikes from nearly coincident times.

These estimates depend on sampling rate. Short excursions may be missed, STEP jumps can produce large differences, and the default check ends at the last pose. A peak alone does not establish physical plausibility. In the [walking regression](../benchmarks/walk-repair/walk-repair.json), the right sole’s peak sampled source acceleration fell from 9,216 to about 4,083 mm/s² at 96 Hz after repairing the injected slips.

### Check the loop seam

To test a clip intended for repeated playback, pass this option to `audit_trajectory` or use it in the trajectory settings for `optimize_motion`.

```ts
const trajectory = {
  objects: ['left_leg', 'right_leg'],
  hz: 96,
  kinematics: { loop: { maxGapMm: 0.001, maxVelocityJumpMmS: 32 } },
}
```

Rust compares every selected vertex at the start with both the final pose and the pose immediately before it. This catches a STEP reset hidden by matching endpoints. It also compares the incoming and outgoing velocity vectors over adjacent sample intervals. Smooth acceleration can produce a measurable difference, so choose limits for your sampling rate and motion. The check assumes a wrap even if the player normally stops. Review the source first if the motion intentionally travels through space.

In the [planted example](../benchmarks/walk-repair/loop-search.json), two extra poses near the restart reduced the peak sampled velocity change from 57.74 to 15.13 mm/s at 24 fps. All 58 contact checks passed. The file was 44% smaller than the passing 48 fps export, with higher peak position error across the clip (0.333 vs 0.087 mm). Set a position tolerance too when that tradeoff matters.

### Check a planted vertex

Use `pins` in `audit_trajectory` or in the `trajectory` argument of `optimize_motion`. Choose zero-based position indices on objects in the selection. Pin multiple points across the sole to detect foot roll around an otherwise stationary ankle.

```ts
const trajectory = {
  objects: ['left_sole', 'right_sole'],
  hz: 96,
  pins: ['left_sole', 'right_sole'].flatMap(object =>
    [7, 21].map(vertex => ({ object, vertex, start: 0, end: 2, toleranceMm: 0.001 }))
  ),
}
const check = await auditGlbTrajectory(frame, bytes, trajectory)
const slipped = check.contacts.filter(contact => !contact.passed)
```

Each of up to 256 pins uses the source vertex at the start of its window as a fixed world anchor. Supply `anchorMm: [x, y, z]` to check an absolute location instead. The grid includes both boundaries and the midpoint in seconds. Rust reports separate source and delivered peaks for 3D distance, XY slide, rise and drop in Z. The worst time refers to 3D distance. The pin tolerance defaults to the trajectory tolerance. Both clips must pass. If the source fails, revise the pose or contact window before increasing the export rate. If only delivery fails, the optimizer can try a denser bake. The anchors assume a stationary surface.

To catch movement that vanishes entirely during baking, the source grid also divides each authored key span inside a pin window into four equal pieces. Set `pinSubdivisions` from 2 to 32. The checker clips spans to each hold and each loop cycle, then maps the interior times through the timing curve. With physics, it includes tick instants inside the hold up to the end of a simulation or replay. All selected objects share these times across every candidate. They count toward the trajectory limits above. The source check is sampled and can miss shorter excursions.

For example, a 60° turn and return can leave a hand stationary in a 1 fps file. The [trajectory test](../tests/trajectory.test.ts) measures 0.670 mm of source drift in the middle of the turn. The optimizer rejects the file even when it is the only candidate. Check `source.passed` before accepting an apparently still exported hand.

Each pin also requires `continuous.status` to be `clear`. Rust checks the delivered vertex over every GLB interval inside the inclusive pin window. It accounts for morph weights, parent transforms and STEP changes. With fixed axes and continuous linear translation and morphs, the maximum distance occurs at a segment endpoint. Otherwise it bounds travel around the midpoint and subdivides ambiguous intervals. For swings the continuous test limits downward penetration. The minimum rise still requires a sampled witness.

A `violation` reports a time in seconds in `sample` and the observed distance or signed drop in `errorMm`. The time can precede or follow the peak. `boundMm` bounds additional travel from the midpoint. An `unresolved` interval fails selection and can indicate exhausted depth or work. Set `pinDepth` from 0 to 20, default 14. The optimizer can retry at the reported time when `maxRefinements` permits. The source and delivery peaks and `sampleCount` describe the original comparison grid.

For each measured violation, inspect `contact.sourceAtSample`. The checker evaluates the source vertex at the reported instant with the original world anchor. It shares one timeline replay across additional times. The result contains `sample`, `errorMm` and `passed`. A swing checks signed drop here. The sampled rise requirement still applies separately.

- If `source.passed` or `sourceAtSample.passed` is false, correct the source or its contact window. Even when the original sampled peaks pass, `optimize_motion` reports the failing contact in `sourceFailure`, stops extra retries and rejects every rate for that source. Per-rate trajectory details retain the local observations. The same diagnosis appears on the affected `balance_export` attempt.
- If the source passes at that instant, a finer bake may help. Check other failures before retrying.
- A clear or unresolved interval has no measured violation and no `sourceAtSample`. A coarse export can omit an entire source movement. Use adequate source sampling and multiple candidate rates. The extra checks cover the reported instants only.

The [arm benchmark](../benchmarks/arm-route/trajectory.json) checks three hand points to 0.01 mm. The [trajectory regressions](../tests/trajectory.test.ts) include a rotating parent that moves a pinned corner 1.464 mm despite three clean poses and a STEP change at the last instant of a hold.

Run `AGENTIC3D_HOME=$(mktemp -d) node --import tsx examples/planted.ts /tmp/planted --no-movies` to check both ankles and all 56 sole rim points. Each GLB has a matching `-contacts.json` report. The example compares maximum drift with an independent Three.js player.

### Repair a planted hand or foot

Use `fit_contacts` through CLI or MCP, or `fitContacts(frame, input)` through the SDK, when the same end of a rig should stay planted for the whole clip. Choose at least three noncollinear bind vertices on the rigid end of the mesh. Supply the intended world positions in millimetres. For the left sole in the planted example, four rim points constrain both the ankle and the foot orientation.

```ts
const preview = await studio.call('fit_contacts', {
  revision,
  groups: [{
    object: 'left_sole',
    followers: ['left_boot', 'left_leg'],
    anchors: [
      { vertex: 0, anchorMm: [-14, -11, 0] },
      { vertex: 7, anchorMm: [-48, 39, 0] },
      { vertex: 14, anchorMm: [-82, -11, 0] },
      { vertex: 21, anchorMm: [-48, -61, 0] },
    ],
  }],
  motion: {fps: 24}, hz: 96, contactToleranceMm: 0.001,
})
if (preview.status === 'corrected') {
  await studio.call('edit', {base: revision, label: 'Plant left foot', changes: preview.changes})
}
```

Rust builds local and world frames from two independent directions, aligns their axes, then uses the mean offset across anchors to locate the tip. The maximum residual checks consistency. Followers receive the same world target and orientation. Only include meshes sharing the same anatomical pivot and bind axes. For existing target or tip rotation tracks, specify a hold window as described below.

The preview checks contact and trajectory fidelity on a GLB with shot metadata disabled. A proposed change must also pass sampled skin determinant and per-mesh self-contact checks. The skin check allows 600 times including uniform samples, stance boundaries, swing keys and repair times. The trajectory grid additionally checks authored key times and the contact midpoint. Separate meshes can still intersect. No changes are returned for stable input, inconsistent anchors, failed playback checks or invalid sampled deformation. A coarse bake may require a higher fps. Unreachable poses raise errors.

The planted example removes both ankle orientation constraints, recovers the poses from the sole rims and exports `sliding.glb`, `repaired.glb` and `contact-repair.json`. The report includes hashes, worst contact drift, per-object export errors and the proposed edits. This exercise uses known fixed anchors. For alternating contacts, add a swing schedule as described below.

### Repair part of an animated stance

Use a group with `hold` when a hand or foot should remain planted for part of an existing animation. Supply the full animation duration and a world-target rig with explicit tip orientation, either a fixed rotation or a track. List each rig once. To repair repeated holds, add `swings` inside the same group. The following example uses the left sole after it lands in [the walking scene](../examples/planted.ts).

```ts
const preview = await studio.call('fit_contacts', {
  revision,
  groups: [{
    object: 'left_sole',
    followers: ['left_leg', 'left_boot'],
    hold: { start: 0.875, end: 2 },
    anchors: [
      { vertex: 0, anchorMm: [-14, -75, 0] },
      { vertex: 7, anchorMm: [-48, -25, 0] },
      { vertex: 14, anchorMm: [-82, -75, 0] },
      { vertex: 21, anchorMm: [-48, -125, 0] },
    ],
  }],
  motion: { fps: 48 }, hz: 96, contactToleranceMm: 0.001,
})
```

The fitter uses the measured source slip time to find the contributing position and rotation keys. It fits those keys and the hold boundaries to the anchors, then checks the new clip. It preserves existing keys outside the hold. Interpolation from adjacent keys into and out of the hold can change, so review those transitions. `repairs[].sample` uses playback seconds. `authoredTimes` lists changed control times before timing delays. The fitter tries up to eight passes and returns changes only after verification. A delivery-only failure leaves the controls untouched. Try a finer bake in that case.

For repeated holds, `hold` covers the entire repair window. Each release ends a stance and each landing starts the next one. The example below checks two planted positions of the same foot. Supply the same vertex indices at each placement.

```ts
const group = {
  object: 'left_sole',
  followers: ['left_leg', 'left_boot'],
  hold: { start: 0, end: 2 },
  anchors: initialRim,
  swings: [{ release: 0.25, land: 0.875, liftMm: 18, anchors: landedRim }],
}
```

The fitter solves a separate pose for every stance and repairs all slipping stances in each pass. Each repair identifies the affected window in `repairs[].hold`. It preserves keys strictly inside the swing. Changed boundary keys can affect the adjacent interpolation. Check `after.swings` for each vertex’s sampled rise and continuous GLB floor check. A failed transition blocks the entire patch. Omit `hold` to generate a new swing instead.

The [walking regression](../benchmarks/walk-repair/walk-repair.json) injects 2 mm of lateral slip before release and 3 mm after landing on both feet. It checks 56 sole points across 337 comparison times. All four holds pass after repair. The recovered GLB matches the original walk byte for byte and passes `auditGlbSupport` at 96 Hz. Run the planted example above to generate `walk-repair.json` and `walk-repaired.glb`.

### Steer a pinned limb around an obstacle

Use `route_limb` through CLI or MCP or call `routeLimb(frame, input)` in the SDK. A world-target rig can bend its elbow or knee in different directions while keeping the endpoint fixed. The solver rotates the local pole around the line from the root to the current target. It preserves the existing target, tip rotation, segment lengths and parent motion. Pin actual surface vertices to test whether the hand or foot stays planted.

[Original and corrected motion](../benchmarks/arm-route/comparison.mp4) · [Search results](../benchmarks/arm-route/search.json) · [Independent playback samples](../benchmarks/arm-route/trajectory.json)

The [arm example](../examples/arm-route.ts) generates a sculpted arm and a moving ball. Run in a disposable project.

```sh
AGENTIC3D_HOME=$(mktemp -d) node --import tsx examples/arm-route.ts "../Arm route" --movie
```

The example saves two editable scenes, a corrected GLB, the search report, a separate trajectory audit and optional movies of the authored poses. Three wrist vertices are pinned to their original world positions. A 15° turn still intersects the ball. A 30° turn passes the 5 mm interval clearance check on the exported GLB. The 24 fps delivery measured under 0.000013 mm maximum pin drift and 0.196 mm peak vertex error on the 96 Hz grid. The example rechecks playback at 137 Hz with 465 comparison times including pin subdivisions.

```js
const result = await studio.call('route_limb', {
  revision, name: 'arm', poleHz: 24,
  anglesDeg: [15, -15, 30, -30, 45, -45],
  pairs: [{ first: 'arm', second: 'ball', min: 5 }],
  trajectory: {
    objects: ['arm'], hz: 96, toleranceMm: 0.3,
    pins: wristVertices.map(({ vertex, anchorMm }) => ({
      object: 'arm', vertex, anchorMm, start: 0, end: 2, toleranceMm: 0.01
    }))
  },
  candidates: [24, 48], hz: 48, maxRefinements: 2
})
```

Supply at least one explicit fixed world anchor for the selected limb covering the entire edit window. Use several noncollinear points to constrain orientation. Each listed pair must have a positive minimum in mm. Only listed pairs are checked. Set `window: { start, end }` to limit the correction in seconds. The default covers the whole clip. Use an authored non-looping animation up to 60 seconds without simulation or retiming. The selected pole may be static or linearly animated.

The search tries up to 16 signed angles in order of increasing magnitude. It uses the first and last sampled violations to time a smooth rise and return, then writes linear pole keys. The default control rate is the lower of 24 Hz and `trajectory.hz`. Use a higher trajectory rate than the control and export rates to inspect the movement between keys. The source gap and skin checks include control times, original keys and pin boundaries. Keep this grid within 600 poses and 4,096 pair measurements. Skin checks reject nonpositive vertex determinants, collapsed triangles and self-contact on the selected rig. These are sampled tests. The separate [continuous interval check](MODELING.md#check-clearance-after-export) covers the listed GLB surface gaps. This procedure does not verify joint torque, anatomical limits or continuous skin quality.

Only `corrected` returns a proposed edit. Apply `changes` with the inspected base revision, then export with `delivery.selected.options`. A passing original returns `unchanged`. A sampled violation at or outside a locked window boundary returns `locked`. If the search fails, inspect `attempts` and the last delivery report when available. The command does not modify project history.

### Alternate stance and swing

Add `swings` to a contact group to move its rig and followers between fixed placements. Start with the original anchors. Each swing specifies release and landing times in seconds, the requested lift in millimetres and the next set of world anchors for the same vertices. Other groups can follow different schedules.

```ts
const anchors = [
  { vertex: 0, anchorMm: [-14, -11, 0] },
  { vertex: 7, anchorMm: [-48, 39, 0] },
  { vertex: 14, anchorMm: [-82, -11, 0] },
  { vertex: 21, anchorMm: [-48, -61, 0] },
]
const group = {
  object: 'left_sole', followers: ['left_leg', 'left_boot'], anchors,
  swings: [{
    release: 0.25, land: 0.875, liftMm: 18,
    anchors: anchors.map(({ vertex, anchorMm: [x, y, z] }) =>
      ({ vertex, anchorMm: [x, y - 64, z] })),
  }],
}
```

Pass the group in `fit_contacts` on a rig with an authored body trajectory that can reach both placements. Use the full animation duration. Leave a positive stance interval before, between and after swings. On looping clips the final placement must match the start. The command preserves existing body and pole tracks and rejects existing target or tip orientation tracks on the selected rigs. Apply the returned animation and rig changes together.

The Rust planner samples a quintic position transition plus a symmetric vertical arc into 17 linear target keys per swing. Orientation uses smootherstep between fitted poses. These tracks remain editable in the scene. Each stance and swing consumes one check per anchor toward the 256-check limit. The 600 skin samples include swing keys. Set the contact tolerance below the lift. Align takeoff, apex and landing with export frames for tight tolerances.

For standalone trajectory audits, set `minRiseMm` on a pin to permit travel during that interval. Both source and delivered vertices must reach the requested height above the anchor and avoid dipping below its Z coordinate within tolerance. The planner uses the lower of each vertex's two stance heights as that reference. Horizontal drift during swing is reported but unrestricted. This checks sampled clearance against a fixed height. It does not check obstacles or dynamic balance.

Run the planted example to generate `walk.json`, `walk.glb` and `walk-check.json`. Omit `--no-movies` for a rendered `walk.mp4`. The two-second example checks a 64 mm advance and 18 mm lift on each side. Independent Three.js playback measures the 56 sole rim vertices at 96 Hz. The [regression test](../tests/world-rig.test.ts) also covers multiple swings on one rig, native and WebAssembly agreement and a bake that loses the apex.
