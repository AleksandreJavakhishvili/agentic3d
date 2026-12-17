# Fixed-step physics

[Supported workflows and gaps](PHYSICS-COVERAGE.md) · [Speed and accuracy benchmarks](PHYSICS-BENCHMARK.md)

[The marble example](../examples/physics.json) drops a brass sphere onto a tray with horizontal velocity. Over one second it rolls toward the raised stop, hits it and travels back.

After evaluating a scene with physics, call `validatePhysics(frame)` to check references against the generated model. Scenes without physics pass validation. Simulation requires at least one rigid body, cloth mesh or [dynamic fiber layer](MODELING.md#strand-dynamics).

```ts
const result = await simulate(frame, 120, 4)
const preview = structuredClone(frame.model)
for (const [name, matrix] of Object.entries(result.frames.at(-1)!.transforms)) {
  preview.objects[name].matrix = matrix.slice()
}
```

## Swept fiber reactions

Set `physics.strandNodeMassKg` between 10⁻¹² and 1000 kg to enable feedback. Enable [strand contact](MODELING.md#strand-dynamics) for impact feedback. The first pass resolves closing velocity for persistent overlaps and discrete contacts. CCD also detects swept entries. The effective mass of each mobile node is this value times its layer's `relativeMass`. Rigid body masses stay as authored.

After each rigid substep the [attachment solve](../src/physics/strand-load.ts) measures how far strand velocities depart from free flight under gravity. It includes restoring springs, relative drag and the initial length projection. Layers on one carrier share a single recoil solve about their combined center of mass. A locked carrier shares translational recoil only. A single-axis carrier uses the combined moment of inertia about that world axis. This constraint affects node velocities as well as rigid motion. The solver changes velocities only. Position changes from recoil appear on the next substep.

Read `strands.<layer>.attachmentLoad` from a simulation sample or `world.strandState()` in the SDK. The world vectors `newtons` and `torqueNmm` are tick averages for that layer, with torque about the carrier center. Fixed and kinematic supports report the load they would receive. No field is emitted without a carrier or when the mass option is absent. This measurement excludes subsequent contact impulses.

The strand contact solver then applies the signed pin share of a closing impact at the current world root. This changes linear and angular velocities immediately. The next substep integrates the changed pose. Repeated contacts read the updated velocities. For two roots on the same body the solver combines their signed contributions before computing translational and rotational inverse mass. A child animated relative to a dynamic parent contributes prescribed motion in the current parent frame. Fixed and kinematic bodies receive no impulse.

Static overlap cleanup after the velocity solve does not add an impulse. Large rotations and impacts within one step are approximated at the sampled pose. Increase substeps and check convergence for sensitive scenes. The rigid contact certificate covers the earlier rigid solve only. See the [single contact proof](../verification/README.md#moving-strand-checks) and [measured velocities](../benchmarks/fibers/README.md#carrier-reaction).

### Carrier load peaks

For the full reaction on the carrier from one layer, read `strands.<layer>.carrierLoad` or `world.strandLoad(layer)`. This includes the attachment load and pin contact impulses. The SDK accessor skips the overlap scan. It returns `undefined` without a measured layer. The field `body` names the nearest physics carrier. Fixed and kinematic bodies report the reaction a support absorbs while maintaining the prescribed pose.

Use this stop in `simulate` or `trace_game` to catch a short load between saved frames.

```json
{"stop":{"kind":"strandLoad","entity":"fine","metric":"forceN","atLeast":0.0009}}
```

The result identifies the first completed tick reaching the threshold and the strongest substep in that tick. The vector is in world coordinates. Use `torqueNmm` for torque about the moving carrier center. Substeps start at one and ties select the earliest maximum. Before the first step or after reset, the peak substep is zero.

- `newtons` and `torqueNmm` average the net vectors over the tick.
- `peakForceN` and `peakTorqueNmm` each report `value`, `vector` and `substep`. Opposing impulses in one substep cancel before the magnitude is measured.
- Impact contributions are impulse divided by substep duration. Changing substeps changes that duration, so compare peaks at the same time resolution. The simulation does not estimate instantaneous material stress.

The [coasting brush check](../verification/README.md#attachment-loads) compares tick averages with independent momentum changes. To verify a particular tick in your own scene, use the native backend and pass the carrier body name to `simulate`.

```json
{"steps":25,"stride":25,"certificate":{"carrier":"lower","tick":20,"check":true}}
```

The [carrier certificate](../verification/README.md#verify-fiber-reactions-in-your-scene) covers the fiber phase of every substep at the chosen tick, even between saved frames. It checks the net effect on one dynamic box, sphere or cylinder. Each sample includes all attached layers, including those on child parts. Inspect `certificate.status`, `carrierChecks` and `layers`. For a rotation constraint, `reactionChecks` counts the substeps with a [verified angular reaction](../verification/README.md#verify-a-constrained-brush). The contact point count is zero in this mode. Use a separate run for rigid contact filters.

## Scene fields

`physics` uses a strict schema.

- `backend` defaults to `rapier`. Choose `native` for the Agentic3D rigid body solver.
- `gravity` defaults to `[0, 0, -9810]` in mm/s². Studio uses world Z up.
- `dt` is the fixed timestep in seconds, from 1/1000 through 1/30. The default is 1/120.
- `substeps` optionally divides each tick into 1–8 equal intervals on either backend. The default is 1. See [coupled substeps](#coupled-substeps).
- `bodies` maps exact model object names to body descriptions. Use an empty object for a cloth-only simulation.
- `cloth` maps authored mesh part IDs to [deformable sheets](#cloth-and-rigid-contact) on either backend.
- `impulses` schedules [instantaneous changes in momentum](#timed-and-off-center-impulses).
- `forces` schedules [sustained forces](#sustained-forces).
- `medium` optionally applies [quadratic drag](#quadratic-drag) in a uniform flow.
- `joints` connects pairs of rigid bodies with [mechanical joints](#mechanical-joints-and-motors).
- `springs` optionally maps stable names to [elastic connections](#springs-and-elastic-cables). Connector poses also appear in samples.

Each body requires `type` (`fixed`, `kinematic` or `dynamic`) and `shape` (`box`, `sphere` or `cylinder`). Optional contact properties are nonnegative `friction` (default 0.5) and `restitution` from 0 to 1 (default 0). Dynamic bodies also accept positive `mass` in kg (default 1), world XYZ `velocity` in mm/s and `angularVelocity` in radians/s (both default to zero), and `ccd` for continuous collision detection (default true).

Dynamic bodies can set `rotationAxis` to `x`, `y` or `z` for spin about one world axis through the center of mass. Set it to `locked` to hold the initial orientation, or omit it for free rotation. Translation stays free in all three directions. Native CCD estimates the rotational sweep from the torque about the permitted axis and its axial inertia. Torque resisted by a locked axis adds no sweep. A joint alone leaves the body free to rotate during integration, so the conservative bound still applies. Initial `angularVelocity` must respect the constraint. For example, a puck can keep its cylindrical collider and stay upright during off-center strikes.

```json
{ "type": "dynamic", "shape": "cylinder", "rotationAxis": "z", "angularVelocity": [0, 0, 2] }
```

Both backends use the scalar moment of inertia about the permitted axis, including the parallel-axis contribution of compound children. The [rotor tests](../tests/rotation-axis.test.ts) exercise tilted boxes, compounds, reset, loads and impacts. Rapier preserves the free spin rate across unloaded substeps for single-axis bodies without joints in scenes without cloth. It keeps the solver’s axial response on substeps with applied loads or contact forces. Floating-point pose integration can still drift.

The native contact audit checks angular impulse balance along the free axis. The constraint absorbs the other torque components. A fully locked body has no free angular component. For [verified contact reactions](../verification/README.md#verify-rotation-reactions), request `certificate.balances: "inertia"`. The observations include the inferred angular impulse from the world constraint and the checker reports `reactionChecks`. For mechanisms with joints, use the separate [joint reaction checker](../verification/README.md#verify-rotation-constrained-joints).

Colliders use the center and scaled dimensions of the mesh's local bounding box. Boxes follow object rotation. Spheres use half the largest dimension as radius. Cylinders use half the larger XY dimension as radius and extend along local Z. These are solid approximations. A torus represented by a box will have no collision hole.

## Check a trajectory against gravity and rebounds

Use `ballistic` in `simulate` or `trace_game` for a dynamic body. Both commands check every completed tick, including ticks between saved frames. A stop or game end truncates the comparison. The watch leaves the simulation unchanged.

Try the [rebound scene](../examples/rebound.json) after building the Rust bindings with `npm run rigid:build`.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/rebound.json >/dev/null
  npm run -s x simulate '{"steps":240,"stride":240,"ballistic":{"body":"marble","toleranceMm":0.000001,"plane":{"normal":[0,0,1],"centerOffsetMm":6,"restitution":0.8}}}'
  npm run -s x trace_game '{"inputs":[{"ticks":120,"x":0,"y":0}],"stride":120,"ballistic":{"body":"marble","toleranceMm":0.000001,"plane":{"normal":[0,0,1],"centerOffsetMm":6,"restitution":0.1}}}'
)
```

The first run checks 241 positions including tick zero and should pass. The game ends at the first tray contact on tick 12. The second request intentionally predicts a weaker rebound. Expect `ballistic.passed` to be false and `ballistic.firstMismatch.tick` to be 12. Read `peak`, `final` and `firstMismatch` for expected and measured world positions. The error is Euclidean distance in millimetres. The tolerance is inclusive. `rmsMm` includes tick zero.

Omit `plane`, `rolling` and `pair` to predict free flight from the measured initial center and velocity under scene gravity. To include rebounds, point `normal` toward the body's side of a stationary infinite plane. The watch normalizes the vector. `centerOffsetMm` is the signed projection of the **center at contact** onto that unit normal. For a sphere on a horizontal floor, add the radius to the floor height. Set the effective normal speed ratio `restitution` from 0 to 1. The center must start on or above the specified plane and gravity must point into it.

The [Rust reference](../portable/rigid/src/ballistic.rs) solves the first contact time from a quadratic. Each subsequent flight lasts the previous rebound duration multiplied by restitution. The reference inverts this geometric sum to locate a sample without stepping through every impact. At finite settling time the normal motion stops. Tangential motion follows gravity throughout. This idealization excludes friction, drag, additional loads, changing support height, resets and game commands. These can explain a mismatch. A disabled watched body ends the request with an error. A pass only establishes agreement at sampled ticks.

### Verify two moving spheres

Use a `pair` watch for one isolated frictionless encounter. For example, this watch expects two spheres with a combined radius of 12 mm and effective restitution of 0.8.

```json
{"body":"left","toleranceMm":0.00001,"pair":{"other":"right","contactDistanceMm":12,"restitution":0.8,"toleranceMmS":0.00001}}
```

Set `ballistic` to that object in `simulate` or `trace_game`. For `tune_ballistic`, pass both that watch and its reciprocal in `watches` to require both trajectories to pass. The [generated pair sweep](../verification/README.md#moving-sphere-pairs) builds complete scenes and requests. Use native entry timing and CCD for fast impacts.

The [Rust reference](../portable/rigid/src/pair_reference.rs) takes the two initial centers and velocities from the backend and masses from the scene. Shared gravity cancels in relative motion. The first approaching root of the separation equation determines the normal. Conservation of momentum and the requested restitution set the changes in normal velocity. Tangential motion stays unchanged. At the impact instant the watch expects outgoing velocity. The report includes `pair.impactSeconds` measured from tick zero, even if beyond the sampled interval, or null for no approaching impact. `pair.peakVelocity` gives the worst velocity sample. Either velocity or center error can trigger `firstMismatch`.

Both bodies must start enabled, dynamic, standalone and non-overlapping. The initial reference ignores later collisions with other objects, friction, constraints, actuation and changes in gravity. Those effects can produce legitimate deviations. The requested distance and restitution are independent reference inputs. Supply them explicitly, including when testing a scene with a different material response.

### Verify sliding and rolling

For sustained contact replace the `plane` option with `rolling`. The [drum request](../examples/requests/check-drum.json) checks the first 100 ticks on a 12° incline before the drum reaches the blocks.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/rolling.json >/dev/null
  npm run -s x simulate - < examples/requests/check-drum.json
)
```

The verifier works with either backend. For native spheres and sideways solid cylinders, `physics.contactTiming: "entry"` also corrects the simulated distance and rotation through straight sliding and a transition to rolling inside a step. This requires a single stationary box face, sustained contact and no external torque. If the measured impulses disagree with straight Coulomb sliding, the solver skips the transition adjustment. Cylinders retain their ordinary midpoint update. Default timing retains the original sliding behavior for replay compatibility.

The watch starts from the measured center, velocity and spin. Specify the expected radius in millimetres and the effective contact coefficient. The normal points from the stationary support toward the body. The infinite plane passes one radius below the initial center. The checker assumes continuous support and constant gravity. It cannot verify the location or extent of the actual supporting geometry.

The [Rust reference](../portable/rigid/src/rolling_reference.rs) uses inertia k m R² with k = 2/5 for a solid sphere and 1/2 for a solid cylinder. The velocity of the point touching the plane is v − R (ω × n). During sliding, friction opposes that slip and changes its speed by 1 + 1/k times the corresponding change in center speed. When slip reaches zero, rolling requires a friction acceleration equal to k/(1+k) times the tangential gravity magnitude. If that exceeds the available friction, the object slips downhill.

- Use a standalone sphere or a cylinder on its side with free rotation. The cylinder must roll perpendicular to its axis. The initial center velocity must be tangential. On slopes the initial slip must point along the slope or be zero. The checker rejects unsupported initial conditions.
- `rolling.initialSlipEndSeconds` is zero for initial zero slip and null for initial slip that never stops. Slip can restart downhill.
- `peak` tracks position error. `rolling.peakVelocity` and `rolling.peakSpin` track velocity and angular velocity vector errors. A watch fails when any of `toleranceMm`, `rolling.toleranceMmS` or `rolling.toleranceRadS` is exceeded. The first such sample appears in `firstMismatch`. This also applies to solver tuning. Orientation, external torques and later impacts are outside this reference model.

### Compare and tune solver settings

Pass the same `ballistic` watch to `refine_physics` to check the 1, 2, 4 and 8 substep runs against the trajectory. Read `ballistic.levels` for the individual checks and `minimumPassingSubsteps` for the smallest passing level, or null if none passed. The usual pairwise differences still measure sensitivity to resolution. Two runs can agree while both miss the ideal trajectory.

Use `tune_ballistic` through CLI, MCP or SDK to test backend, timing and substep choices on a saved revision. The [example request](../examples/requests/tune-ballistic.json) compares three settings on the same marble scene.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/rebound.json >/dev/null
  npm run -s x tune_ballistic - <examples/requests/tune-ballistic.json
  npm run -s x refine_physics '{"steps":240,"changes":{"solver":{"contactTiming":null}},"ballistic":{"body":"marble","toleranceMm":0.001,"plane":{"normal":[0,0,1],"centerOffsetMm":6,"restitution":0.8}}}'
)
```

The tuner runs the authored configuration first. Omit `alternatives` to try native default timing, native entry timing and Rapier at each refinement level. Alternatively supply up to 12 overrides. Each starts from the authored settings. Omitted fields inherit. Set `contactTiming` to null to clear entry timing when switching to Rapier. Duplicate configurations run once. A failed alternative reports its error. Invalid baseline settings fail the request.

Each fresh world runs all requested ticks without game rules. Every watch (up to 16 distinct bodies) must meet its tolerance on every tick. Each run uses its own measured launch state. Inspect the initial readings before attributing differences to integration alone. `selected` indexes the passing trial with the fewest configured substeps, breaking ties by trial order. It is null if none pass. Extra collision splits and different internal iteration counts can change runtime. Benchmark cost independently. When a different trial wins, pass the returned revision-pinned `edit` to the edit command after review. A null edit leaves the authored configuration in place. Tuning only measures the requested trajectories. Check gameplay and other contacts separately before adopting a change.

## Speed-dependent rebound

For native rigid bodies, set `restitutionCurve` on a body to override its scalar restitution. Supply 2–32 strictly increasing speeds in mm/s and coefficients in [0, 1]. For example, a curve with these two knots gives 0.6 at 200 mm/s.

```json
[
  {"speedMmS":100,"restitution":0.8},
  {"speedMmS":300,"restitution":0.4}
]
```

At each point the native impulse solver evaluates both materials at the incoming relative normal speed, including angular velocity. It interpolates linearly between knots, holds the nearest endpoint outside the range, and averages the two results. A scalar material contributes the same value at all speeds. The low-speed cutoff applies to resting and penetrating contacts. For both scalar and curve materials, the first contact bypasses this cutoff when penetration is at most 1e−7 mm and the estimated initial gap along the contact normal exceeds 1e−7 mm. The estimate subtracts penetration from relative center travel toward the surface. This can change slow rebounds in existing native replays. Rotation can make the gap estimate less accurate. Penetration correction uses the normal component of relative center travel per second. Rapier rejects curve scenes, including backend overrides. Omit the field to use scalar restitution again.

The contact audit and certificate report the effective pair coefficient at each point. For speed curves, Lean independently computes the effective coefficient from the recorded body properties and incoming velocity. Set `certificate.materials:true` to check constant materials too. See [contact material checks and scene replay](../verification/README.md#verify-contact-materials-and-replay-a-scene). Measurement provenance remains a separate question.

### Fit a curve from normal impacts

Run `npm run -s x calibrate_restitution - <benchmarks/restitution/measured.json` or call the same command via MCP or SDK. Each entry in `fit` and `holdout` has a unique `id`, positive `speedMmS` and observed `restitution`. Use at least two distinct fitting speeds. Reserve separate specimens or trials before fitting. Each set allows up to 512 records. The command cannot detect repeated measurements with changed IDs.

The command fits a constant mean and an endpoint-constrained line by minimizing squared coefficient error. It evaluates each model through the native single-contact solver without gravity or a bounce cutoff. Compare the `holdout` errors for both models and inspect `outsideFitSpeeds` for extrapolation. The result includes a scalar `restitution` and a two-knot `restitutionCurve`. Supply the curve on both bodies to reproduce the fitted pair response. This also changes their interaction with other bodies. The fit itself leaves history unchanged.

The [measured benchmark and data attribution](../benchmarks/restitution/SOURCE.md) cover 219 impacts of nine hurling balls. Three balls were reserved for evaluation. For separate measurements of translation and spin, use the planar calibration below. Its optional scalar edit clears any existing curves on the two target bodies.

## Calibrate a sphere impact

Use `calibrate_impact` from the SDK, CLI or MCP to estimate a pair's effective restitution and friction. Use a uniform solid sphere and a stationary flat support. The motion must lie in the XZ plane with spin about Y. The model assumes a single instantaneous impact, a +Z surface normal and negligible external impulse during contact. It omits rolling resistance, deformation history and speed-dependent coefficients.

```sh
npm run -s x calibrate_impact - <examples/impact-calibration.json
npm run -s x help calibrate_impact 'fit.*.before'
```

The [synthetic example](../examples/impact-calibration.json) has three fitting impacts and two independent test cases. It recovers restitution 0.6 and friction 0.25 with zero held-out error. This verifies the calculation on constructed inputs. No measured material properties ship with this example.

### Prepare observations

1. Use one sphere radius in millimetres and one pair of materials per request. Transform each impact to the same contact axes. A positive Y spin gives the bottom of the sphere a negative X velocity relative to its center.
2. Record the incoming and outgoing states at contact as `[vx, vz, wy]`. The first two numbers are center velocities in mm/s and the third is angular velocity in rad/s. Use negative incoming Z velocity and nonnegative outgoing Z velocity. For video estimates extrapolate the free-flight trajectories to contact. Samples far from contact can include a significant gravity contribution.
3. Set `toleranceMmS` from measurement accuracy before fitting. It applies separately to each velocity component and to spin error multiplied by radius. Use a unique `id` per impact and keep 1–256 records each in `fit` and `holdout`. Exact before/after copies across the split are rejected. Keep separate trials at new speeds for the holdout. Include sliding in both sets and vary initial spin to test slip reversal.
4. Inspect `status`, the estimated pair parameters and the per-impact predictions. Save the input alongside `inputSha256`, which covers the normalized observations, radius and tolerance. The optional edit target has no effect on the fit.

### Interpret the fit

The normal fit minimizes squared rebound velocity error for restitution e between zero and one. The tangential fit holds e fixed. Let R denote radius, u = vx − R wy, and j the signed tangential impulse per unit mass. For a uniform sphere, the center speed changes by j and the surface spin term R wy changes by −2.5 j. Sticking takes |u|/3.5 impulse per mass. Sliding caps that magnitude at μ (1 + e) |vz|. The estimator minimizes the sum of squared tangential velocity and surface spin errors over the intervals between all sticking thresholds.

The native contact constraint predicts `after` for each trial using the fitted pair values at first touch with a zero bounce cutoff. This isolates the impulse response from collision detection, gravity and time integration. Each `residualMmS` array is predicted minus observed, with the last component converted to surface speed. `maxErrorMmS` is the largest absolute component. RMS covers all three components across all trials.

| Status | Interpretation |
| --- | --- |
| `validated` | Predictions meet the supplied tolerance on both sets and the holdout constrains friction. This concerns only the supplied observations. |
| `underdetermined` | Fitting data cannot uniquely identify friction. Inspect `frictionLowerBound` and `evaluatedFriction`. Trials with no initial slip provide no friction information. |
| `outsideTolerance` | An identified fit misses at least one component on the fit or holdout set. Inspect the offending trial before changing parameters. |
| `unconfirmedFriction` | Predictions pass but the holdout does not establish a finite friction range. Collect independent sliding impacts. |

`fitFrictionRange` and `holdoutFrictionRange` intersect the friction values satisfying the tangential and spin tolerances at the fitted restitution. A null upper bound means all larger friction values are also compatible. A null range means the tangential constraints disagree. These are deterministic tolerance intervals, without a statistical confidence interpretation. For exact sticking data the reported friction lower bound is the onset of sticking, while the tolerance interval may extend lower.

### Preview and apply

Optionally supply `"target":{"revision":2,"sphere":"ball","support":"floor"}` using names from a saved native scene. A validated fit returns an `edit` request with a pinned base. Review it with `review_edit` and commit with `edit` only when desired. The command itself leaves history unchanged. The preview checks body types and collider shapes. It does not check that the selected geometry, speed, material or contact orientation matches the experiment.

The native solver averages coefficients across each contact. The proposed edit sets **both** the dynamic sphere and fixed box to the fitted pair values, affecting all their other contacts. The observations alone cannot separate the individual bodies' coefficients. Use `simulate` with `observe` to check velocity and spin in the target scene. Use [timestep refinement](#check-timestep-sensitivity) to measure integration sensitivity.

## Cloth and rigid contact

Run `node --import tsx benchmarks/cloth/review.ts --movie` from the studio directory to reproduce [Catch](../examples/catch.ts). The script writes the editable JSON, a still and an animated GLB in the parent directory. Add `--native` to select the in-house solver and write separate `Native Catch` files. The optional movie flag uses ffmpeg to encode a one-second MP4.

A 10 g sphere drops onto a 40 g sheet spanning 60 mm. The sheet uses a 13 by 13 grid pinned around its perimeter. Only the sphere and sheet collide. The brass frame and backdrop are visual parts. In the local Rapier 240 Hz run with six substeps the lowest point after one second was 13.68 mm with the load and 24.10 mm without it. Filtering the contact left the sheet at 24.10 mm and allowed the sphere to fall through. These are numerical regression measurements. The sheet material has no calibration to a particular fabric.

The [clearance check](../benchmarks/cloth/clearance.ts) computes the distance from the sphere center to the closest triangle and subtracts its radius at each of 241 poses. A negative gap indicates penetration. The six-substep setting costs additional solver work and applies only to this example. This test covers the sampled poses. It cannot guarantee clearance between frames.

Run `node --import tsx benchmarks/cloth/compare.ts` to repeat both checks and timings. The last column measures 240 calls to the SDK's world step on one development Mac. It excludes initialization, rendering and distance queries. Each configuration gets a warmup and seven timed runs in alternating backend order.

| Backend | Substeps | Minimum gap (mm) | Closest tick | Final gap (mm) | Median ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| native | 1 | 0.49964 | 22 | 0.50000 | 28.99 |
| rapier | 1 | -1.33770 | 20 | -0.05741 | 150.70 |
| native | 6 | 0.50000 | 188 | 0.50000 | 158.64 |
| rapier | 6 | 0.02026 | 21 | 0.33098 | 898.08 |

Native uses extended position-based dynamics with eight alternating constraint passes, equal vertex masses, 180 N/m edge springs and 12 N/m springs between opposite vertices across a shared edge. The latter approximate bending. The native sheet reached 22.74 mm under load and 25.35 mm both empty and filtered at one second with six substeps. Material response differs between solvers, so the clearance and timing results alone cannot establish which predicts a real fabric better.

Native tests the whole triangle against spheres and distributes reaction by barycentric weights. Boxes and cylinders test individual vertices, so small features can pass between samples. Refine the mesh near those contacts. Rigid contacts solve before cloth each substep. Fast relative motion can tunnel. Increase substeps and measure the gap at the required speed. Fractional impact capture requires a rigid-only native scene.

For a scene with a mesh part named `net` and a sphere part named `marble`, a two-pin setup looks like this.

```json
{
  "backend": "rapier",
  "dt": 0.004166666666666667,
  "bodies": { "marble": { "type": "dynamic", "shape": "sphere", "mass": 0.01 } },
  "cloth": { "net": { "mass": 0.04, "radius": 0.5, "pins": [0, 12], "damping": 2 } }
}
```

- Each mesh vertex becomes one particle. Share vertex indices across adjacent triangles. A split shading seam creates separate particles. Use an independent, unparented mesh with consistent winding, no unused vertices and no transforms keyed on the part. Up to eight sheets are allowed with 4096 vertices and 8192 triangles per sheet.
- Set total mass in kg and collision radius in mm. Linear damping defaults to zero, friction to 0.5. Collision layers work for both the cloth and its rigid counterparts.
- `pins` fixes zero-based evaluated vertex indices in world space. For moving supports, `attachments: { rail: [0, 1, 2] }` binds vertices to their initial offsets from a rigid body named `rail`. Each vertex may have only one binding. Check indices again after topology changes.
- Each `simulate` sample includes `cloth.net.minMm`, `maxMm` and `maxDisplacementMm` measured in world space from the initial layout. Use a contact stop with pair `["net", "marble"]` to pause on first touch. For all vertices call `world.clothPositions("net")` on an open SDK world. It returns a fresh array of XYZ triples in mm.
- Use `motionFrames` for deformed geometry. Rigid transform matrices alone cannot reproduce the sheet. Preview, movies and GLB morphs follow the [deformation sample limits](MODELING.md#compressing-fibers-against-a-moving-box). Freezing stores a new mesh and preserves other instances of the original asset.
- Both backends support cloth in studio scenes and [sandbox games](SANDBOX.md#jump-from-a-cloth-surface). Collection and flight games reject cloth. Ray queries, direct impulses and motion thresholds apply to rigid bodies. A sheet cannot carry child objects or fiber layers.

### Contact between sheets

With `physics.backend` set to `native`, distinct sheets interact when both collision filters allow it. The target separation is the sum of the two particle radii. Use separate layer names and `collidesWith` to select contacts. The SDK's `setCollisions(name, [])` releases a sheet and `setCollisions(name)` restores its authored filter. Agents can stop on the beginning of a contact between two sheet names, just as for rigid pairs.

The solver refits triangle bounds each pass and checks vertex-to-face and interior edge-to-edge distances. It distributes normal and friction corrections by inverse mass and contact position. Simultaneous contacts on a pair share a correction step when both sheets move. This limits bias toward whichever triangle the solver visited first. Initial overlap correction also adjusts the previous particle positions to avoid adding launch velocity.

Run `node --import tsx benchmarks/cloth/review.ts --layers --movie` to generate the [Layers example](../examples/layers.ts), a still, animated GLB and MP4 in the parent folder. Omit `--movie` to skip video encoding. An 8 g loose square drops onto a 40 g net. Both meshes deform. The [surface check](../benchmarks/cloth/layers.ts) measures the closest distance over all triangles in each of the first 241 poses, including the initial pose. At 240 Hz with three substeps the 1 mm target yielded a minimum of 0.987 mm on tick 16 and 0.999 mm on tick 240. The contact has a small numerical compression at impact.

Sheet contacts use discrete sampling. Start with separated surfaces and make relative travel per substep small compared with the combined radii. The solver cannot reliably untangle intersecting meshes or detect a sheet passing completely through another between samples.

### Cloth self-collision

Set `physics.backend` to `native` and enable `selfCollision: true` on each sheet that needs it. Omission leaves self-collision off. Rapier scenes reject this option when enabled. It acts independently of filters for interactions with other parts. The target separation is twice the particle radius. Use shared indices and several edges across any intended fold. The solver ignores a vertex against its own faces and their immediate neighbors, and ignores edges sharing or directly connected by a mesh edge. This allows local bending. Coarse folds, initial intersections and fast motion can still penetrate.

Self-contact uses the same vertex-to-triangle and edge-to-edge constraints as contact between sheets. The solver traverses unique pairs of branches in a triangle tree and caches nearby features. It rebuilds candidates when any vertex travels more than half the search padding. Dense regions exceeding the cache budget continue testing contacts without reusing the list.

[Fold](../examples/fold.ts) uses one continuous sheet with its base pinned on the Z=0 plane. Generate a still, editable scene and animated GLB, then stop at the first self-contact in an isolated workspace.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  node --import tsx benchmarks/cloth/review.ts --fold
  npm run -s open -- ../Fold.json
  npm run -s x simulate '{"steps":240,"stride":240,"stop":{"kind":"selfContact","entity":"ribbon","phase":"begin"}}'
)
```

Add `--movie` to the review command to export MP4. The [measurement](../benchmarks/cloth/fold.ts) samples 241 poses at 240 Hz with four solver substeps. With self-collision off, the flap passed through the base and reached Z = −38.575 mm. With it on, first contact occurred at tick 10. The flap reached its minimum height of 0.989 mm at tick 13 and ended at 0.995 mm for a 1 mm target. Heights measure the free flap against the base plane and exclude the connecting bend.

For enabled sheets, `world.selfContact(name)` and `cloth[name].selfContact` report whether any substep touched in the last completed tick. The normal pair list continues to contain distinct objects only. Both `simulate` and `trace_game` accept the breakpoint above. Use `phase: "end"` for the first separated tick after contact.

## Coupled substeps

For a 120 Hz game with springs and moving contacts, try `physics.substeps = 2`. The game and its recordings keep the same tick numbers. Each tick advances two intervals at 240 Hz. Springs and driven poses update for each interval. The solver may also subdivide internally for collision detection.

- Impulses fire once at the start of the outer tick. Scheduled forces, drag and torque use the initial state and stay constant for the full tick.
- Contact samples include any pair detected during the tick. A brief collision may have ended by the sampled pose. Native impact capture reports the first hit as a fraction of the outer tick.
- Spring loads average the interval readings, including magnitudes for point mounts. Samples report final transforms and velocities.

Run `node --import tsx benchmarks/grip/review.ts --timings` to compare one, two and four substeps on the [friction grip](#testing-a-friction-grip). These local median wall times include simulation setup and sample collection over 1.4 simulated seconds. The benchmark rotates run order, discards three warmups per variant and measures fifteen runs each.

| Backend at 120 Hz | Substeps | Height at 1 s (mm) | Median run (ms) |
| --- | ---: | ---: | ---: |
| Native | 1 | 53.49 | 15.65 |
| Native | 2 | 53.84 | 34.52 |
| Native | 4 | 53.89 | 49.99 |
| Rapier | 1 | 46.97 | 8.20 |
| Rapier | 2 | 54.02 | 17.22 |
| Rapier | 4 | 53.91 | 34.41 |

The guide target is 54 mm. The mount can deflect under load, so closeness to the guide alone cannot establish physical accuracy. Compare convergence and cost on your own scene. Existing projects stay at one substep unless edited.

## Plan a planar path

Call `world.planPath({from:'pearl',floor:'deck',target:[76,0],margin:1.5})` or the identical method on a live sandbox session. This reads current poses without advancing the simulation. See [Tide Gardens](SANDBOX.md#plan-and-drive-a-route) for automatic steering and replay.

The planner shrinks the supporting box by the mover's radius plus margin. It expands obstacle footprints by the same amount and discards shapes outside the height occupied by a sphere resting on the floor. Upright boxes retain their yaw with square expanded corners. Round obstacles use circumscribed 16-sided polygons. Tilted boxes and cylinders use bounding spheres. These conservative shapes can close a narrow route. The planner checks direct visibility first, then runs A* over mutually visible corners with Euclidean distance costs. The graph accepts up to 512 nodes including the endpoints. Equal-cost choices follow stable body and vertex order.

`start-blocked` and `target-blocked` can indicate insufficient clearance from the edge of the floor itself. The returned clearance describes the geometric plan. Inertia and controller response affect the driven trajectory. The planner assumes the player is supported and uses XY positions throughout. It does not check whether the mover is airborne or able to climb a step.

### Forecast a moving body

Give `planPath` a `sweep` to reserve space for future motion. For example, on [Harbor Shift](SANDBOX.md#reroute-around-moving-obstacles) use the following SDK call.

```ts
const plan = world.planPath({
  from: 'pearl', floor: 'deck', target: [74, 0], margin: 2,
  deferKinematic: true,
  sweep: { bodies: ['gate0', 'gate2'], ticks: 480 },
})
```

The forecast uses the same animated transforms as physics from the current world tick through the inclusive horizon. It computes a world-axis bounding box for each specified kinematic collider across the sampled poses and uses those boxes for path planning. The query leaves the simulation clock and bodies unchanged. Current filters and enabled states apply. The returned `swept` bounds use mm before player clearance. Up to 16 bodies and 12,000 future ticks are supported. The forecast samples discrete poses and can miss motion between ticks. Use replay to verify the driven trajectory.

## Measure surfaces with rays

Use `castRays` on a live physics world or sandbox session. Through CLI, MCP or the SDK, pass the same array as `rays` to `simulate` or `trace_game`. Each sampled frame or trace sample gains a `hits` array in input order. For example, measure the space ahead of the player and the distance from its center to the floor.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/prism-lock.json
  npm run -s x simulate '{"steps":0,"rays":[{"from":"pearl","direction":[1,0,0],"maxDistance":200},{"from":"pearl","direction":[0,0,-1],"maxDistance":10}]}'
)
```

At spawn, the first hit is the coral barrier 33 mm ahead and the second is the deck 4 mm below the center. The ball has a 4 mm radius, so its bottom touches the deck.

- Each ray requires a nonzero `direction` and positive inclusive `maxDistance` in mm. The engine normalizes directions. Set `origin` to a world point, defaulting to zero. With `from`, the origin becomes a world-axis offset from a named collider center. By default directions and offsets stay aligned to world axes as a ball rolls. Set `space: "local"` to follow the rotation of `from`.
- A body-relative ray skips itself and respects both bodies' current collision filters. A disabled source returns null. A world ray sees all enabled bodies regardless of contact filters. Narrow either query with an optional `layers` allow list or an `exclude` list of body names. Unknown references fail validation.
- Each result is null on a miss or contains `body`, `layer`, `distance`, world `point` and unit `normal`. A ray starting strictly inside a body reports the exit surface. Equal distances resolve in ascending body name order. Queries leave solver state untouched.
- By default both solvers use the same box, sphere and capped cylinder queries against their current poses. These measure fitted colliders. To check rendered pixels and visual occlusion use [game observation](SANDBOX.md#inspect-the-game-camera).
- Batch 1 to 128 rays at a time. Each ray counts toward the command's per-sample output budget. The implementation scans bodies linearly and shares transformed collider geometry across a batch. See the [feedback example](SANDBOX.md#steer-from-live-measurements).

### Measure triangle meshes

Use `"surface":"mesh"` on an individual ray or a whole fan to measure rigid parts with holes, bevels or other detail missing from their fitted colliders. The [clearance example](../examples/mesh-clearance.json) has a torus above a tray. Compare two rays through the center and one aimed at the rim.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/mesh-clearance.json >/dev/null
  npm run -s x simulate '{"steps":0,"rays":[
    {"origin":[0,0,10],"direction":[0,0,-1],"maxDistance":20},
    {"origin":[0,0,10],"direction":[0,0,-1],"maxDistance":20,"surface":"mesh"},
    {"origin":[10,0,10],"direction":[0,0,-1],"maxDistance":20,"surface":"mesh"}
  ]}'
)
```

| Ray | First hit | Distance |
| --- | --- | ---: |
| Center, default collider | Top of the torus bounding box | 8 mm |
| Center, mesh | Tray through the opening | 16 mm |
| Rim, mesh | Torus surface | 8 mm |

Mesh hits add `triangle`, a zero-based face number in the evaluated mesh of `hit.part ?? hit.body`. Read the three vertex indices starting at `3 * triangle`. The query checks both sides. Its world normal follows triangle winding, so an open or inconsistently wound asset can have inward normals. Material transparency and smooth shading do not change the hit.

The [mesh reader](../src/physics/mesh-reader.ts) indexes each mesh on first use and shares the index across instances and frames within a world. A prepared query reads current rigid poses, disabled bodies and filters. Only rigid bodies and their compound members participate. Visual children without colliders, cloth and fibers are excluded.

Use mesh mode with `castRays`, `prepareRays`, sampled `ray` breakpoints and [rule probes](SANDBOX.md#rule-probes). Rigid contact response uses fitted primitives by default. Enable the mesh separately for physical contact.

### Fixed and animated mesh contacts

Set `{"type":"fixed","shape":"box","contactSurface":"mesh"}` on a standalone body. Both backends collide moving rigid bodies with the evaluated triangles on either side, including open planes. A triangle surface has no solid interior. Sensors, walking controllers on the mesh and compound mesh bodies are unsupported. For native CCD, set `physics.contactTiming` to `"entry"` to resolve the first hit even if a body ends the interval intersecting a triangle.

In [Ring drop](../examples/ring-drop.json), two spheres start at the same height. One passes through the opening while the other rebounds from the rim. Stop at the first rim impact on tick 12.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/ring-drop.json >/dev/null
  npm run -s x simulate '{"steps":40,"stride":40,"stop":{"kind":"contact","phase":"begin","pair":["form","rim"]}}'
)
```

For a [procedural heightfield](MODELING.md#shape-definitions), the native rigid solver locates candidate cells in the tile’s scaled local XY grid. This works for discrete contacts, translation sweeps and rotation sweeps. The solver checks adjacent cells on grid lines and the corresponding side walls at the perimeter. A query reaching the bottom plane also tests the base fan. Broad sweeps can still visit the entire tile. The [grid tests](../tests/terrain-grid.test.ts) compare candidates with an exhaustive scan and check an impact through a rotated tile.

The grid traverses the top in row order, followed by walls and base. Exact ties between different contact normals or points may resolve differently from a generic mesh tree. Preserve the procedural shape when reproducing a simulation. Rapier retains its triangle mesh path for rigid contacts.

On both backends, sampled mesh rays, bounded mesh casts and walking probes use the local grid for procedural heightfields. Rays clip their segment to the tile and narrow the X range per row. Casts select the cells inside the swept probe bounds. With `surface: "mesh"`, queries use the terrain even if the body's contact surface is a box. The winning triangle number refers to the evaluated mesh. At shared edges an exact ray tie follows grid traversal order, so converting a heightfield to a generic mesh can change the reported face and normal. Shape cast verification still considers every eligible face. See the [terrain benchmark](PHYSICS-COVERAGE.md#terrain-contact-timing).

For a moving platform, set `{"type":"kinematic","shape":"box","contactSurface":"mesh"}` and animate the part’s position or rotation. Its motion follows the authored track even when a rigid body pushes against it. Both native and Rapier support this configuration.

In [Lift frame](../examples/lift-frame.json), a square frame rises at 6 mm/s. After 180 ticks the center sphere remains at the origin inside the opening and the rider’s center reaches Z = 3.4 mm.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/lift-frame.json >/dev/null
  npm run -s x simulate '{"steps":180,"stride":180,"observe":["center","rider"]}'
)
```

Native uses relative translation for a sliding mesh. When either surface rotates, it predicts both poses and evaluates each candidate triangle at that time. The [moving mesh tests](../tests/mesh-kinematic.test.ts) check transfer of normal velocity from the moving edge, first contact times and nearby misses. These between-sample timing checks apply to native physics.

Native finds the nearest triangle for a sphere and clips triangles against boxes or inscribed 64-sided cylinder prisms. It retains the deepest contact patch and merges aligned ties. Rapier uses its triangle collider with two-sided internal edge correction. Expect differences at corners and seams. In the [rim tests](../tests/mesh-contact.test.ts), a Rapier box moving at 50 mm/s rebounded at about 53 mm/s at unit restitution. Avoid using this setup for energy measurements.

Walking characters follow the selected contact surface. Continuous `rayTransit`, fiber collisions and default queries still use the box proxy. Select `surface: "mesh"` for sampled rays and [shape casts](#sweep-against-triangles). Primitive geometry certificates reject mesh impacts.

With CCD enabled, native checks [hidden mesh crossings](#hidden-rigid-crossings) for spheres, boxes and cylinders. Translation can include constant acceleration. Rotating boxes, spinning cylinder prisms and orbiting members of dynamic compounds use the [arc search](../src/physics/arc-crossing.ts). The cylinder uses the same inscribed 64-sided prism for the sweep and the impact. Even axial spin changes that prism’s orientation.

The [mesh solver](../src/physics/mesh-contact.ts) checks each nearby triangle independently. It uses the predicted poses and a bound on how far a material point can depart from the straight line between poses. If a plane separates the body from the triangle throughout an interval, the solver skips that interval. Otherwise it checks the earlier half first. Each triangle has a search budget of 4,096 subdivisions. Reduce the timestep if the search reports a convergence error.

By default the solver checks for hidden crossings when both endpoints of a subdivision are clear of the entire mesh. Endpoint contacts use the discrete solver, so a contact with one triangle can hide a separate crossing on another triangle in that mesh. The mesh can follow animation. Free dynamics and vertex deformation of the mesh collider are unsupported.

The [mesh crossing tests](../tests/mesh-crossing.test.ts) compare sphere rebounds with reflected velocities and check the native low-speed restitution cutoff. In the box and cylinder edge tests, the bottom reaches the panel at 4 ms and the footprint clears the edge at 6 ms. Both endpoints of the 10 ms step are clear. Moving the body 0.06 mm farther out makes it clear the edge at 3 ms, avoiding the impact. The rotation tests compare impact times with analytic predictions for a spinning box, a spinning cylinder prism and a sphere orbiting a shared center of mass. The Z3 mesh cases cover translation only.

### Mounted sensors and fan scans

Use `space: "local"` with `from` to rotate the offset, direction and any explicit probe orientation with the current source collider. Offsets remain in millimetres regardless of object scale. The origin is relative to the fitted center of the root collider. A compound sweep translates each member by the same root-relative offset. The engine samples the mount at query time and holds that orientation fixed during the sweep. Returned positions and normals stay in world space.

Pass a single fan object in place of a ray array to `world.castRays`, `session.castRays`, `simulate` or `trace_game`. The SDK exports `RayBatch` for either form. The following scan mounts five rays 2 mm below the center of the [Canal Sprint](GAME.md#canal-sprint) kart so they can see the low rails.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/canal-sprint.json >/dev/null
  node -p "JSON.stringify({...require('./examples/replays/canal-sprint.json'),stride:50,rays:{from:'kart',space:'local',origin:[0,0,-2],direction:[0,1,0],maxDistance:180,count:5,arcDegrees:120,includeSensors:true}})" | npm run -s x trace_game -
)
```

At tick zero, `hits` lists rail1, rail3, rail4, rail0 and rail0. The angles are −60°, −30°, 0°, 30° and 60° about the kart's +Z axis. A miss leaves a null in its slot. A scan observes fitted rigid geometry, so a ray above a rail can miss even if the rail is visible on screen.

- Pick `count` from 2 through 128. Each ray counts toward the command's sample budget.
- Set `arcDegrees` above zero and below 360 for a centered scan including both endpoints. Odd counts include the center direction. At exactly 360 the first ray points along `direction`, then advances by 360/count degrees without repeating the first ray.
- Set `axis` to rotate about a different axis in the selected query space. Rotation follows the right-hand rule. Use a perpendicular axis for a flat fan. An oblique axis creates a cone. Parallel axes are rejected.

### Beam crossings between physics samples

Use `stop: {"kind":"rayTransit","index":"any"}` with `rays` in `simulate` or `trace_game`. This checks for an eligible collider entering the finite segment during a substep. It can detect a complete crossing when the readings at both ends are empty. To monitor just one ray, specify its zero-based index.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/physics.json >/dev/null
  npm run -s x simulate '{"steps":30,"stride":30,"rays":[{"origin":[-60,0,32],"direction":[1,0,0],"maxDistance":80}],"stop":{"kind":"rayTransit","index":"any"}}'
)
```

The falling marble enters on tick 6, about 86% through that tick. The breakpoint includes the tick, one-based substep, fraction of the entire tick, beam index and hit. The hit gives the body, optional compound part, world point, outward normal and distance along the beam from its origin at entry. The saved sample shows the completed tick. For a live SDK world, supply `{rayTransit:{rays,index:'any'}}` as the second argument to `openPhysics`. Read `world.rayTransit()` after each step. The result resets on the next step.

To watch several independent entries in the SDK, pass `rayWatches: [{query, target: 'orb'}, {query: otherRay}]` to `openPhysics`. Read `world.rayCrossing(0)` and `world.rayCrossing(1)` after each step. Each watch returns its first entry or null, independently of `world.rayTransit()`. Each watch contains just one ray, so its hit has index zero. [Game beam triggers](SANDBOX.md#beam-triggers) use the same watches.

- The detector considers each eligible collider part independently, including objects behind another surface. A part already overlapping at the beginning of an observation interval is skipped for that interval. It can register again after a sample shows it clear. The earliest fraction wins across the batch. Exact ties favor the lowest ray index, then the first collider in name order. For nearest visible surface changes, use the [ordinary ray breakpoint](#stop-when-a-probe-changes).
- The [detector](../src/physics/ray-transit.ts) interpolates pivots linearly and orientations along the shortest arc between observed poses. Offset members follow their owner’s turn around the animated root origin for kinematic bodies or the assembly center of mass for dynamic bodies. A local mount turns both the beam direction and its offset from the center. A world-axis beam follows the center with a fixed world offset.
- For rotating pairs, the [numerical search](../src/physics/segment-arc.ts) checks earlier intervals first. It discards intervals using bounds on relative speed or separation along a fixed axis. The contact tolerance is at least 1e-10 mm and scales with distance. A grazing hit can register slightly early. An unresolved search raises an error.
- For animated kinematic bodies, [extra observation times](../src/physics/observation.ts) split each physics substep at transform keys and loop boundaries. The sampler subdivides continuous turns above 90° using cumulative Euler travel, including animated ancestors. This captures full turns and reversals even when the start and end poses coincide. The solver still advances on its original schedule. The reported fraction refers to the entire tick. Excessive subdivision raises an error.
- Dynamic bodies use intermediate poses exposed by the solver. These include native continuous collision detection (CCD) subdivisions and Rapier adapter angular subdivisions. A crossing on the way to a rebound can register even if both authored endpoints are clear. Observing a beam does not request extra integration steps.
- A turn or rebound hidden entirely between two available poses can still be missed. For example, a spinning sphere may carry a beam while its collision shape needs no angular subdivision. Rapier’s internal collision steps are opaque to the adapter. Smooth easing and curved pivot motion are approximated between observations. A discontinuous key or loop reset can produce a sweep across the jump. Increase physics substeps for finer sampling. Resets between ticks are excluded. [Regression tests](../tests/ray-transit.test.ts) compare both backends with calculated entry times, including a counter-rotating mount and target.

To try a turning scanner, load Canal Sprint and replay its controls with five local beams.

```sh
npm run -s open -- examples/canal-sprint.json
node -p "JSON.stringify({...require('./examples/replays/canal-sprint.json'),stride:300,rays:{from:'kart',space:'local',origin:[0,0,-2],direction:[0,1,0],maxDistance:25,count:5,arcDegrees:120,includeSensors:true},stop:{kind:'rayTransit',index:'any'}})" | npm run -s x trace_game -
```

Beam index 3 reaches `gate1` about 71.6% through tick 250.

### Repeated SDK measurements

On a live physics world or game session, prepare a batch once and call the returned function after each step. It captures the query inputs. Every reading uses current poses, velocities, enabled bodies and filters. The reader expires when the world is freed. Use `castReport` when you need full ordering or miss evidence.

```ts
const forward = { from: 'kart', space: 'local' as const, maxDistance: 180 }
const scan = world.prepareRays({ ...forward, direction: [0, 1, 0], count: 5, arcDegrees: 120 })
const sweep = world.prepareShapes([{ ...forward, direction: [0, 1, 0], exclude: ['west', 'east', 'bridge'] }])
world.step()
const hits = scan()
const [obstacle] = sweep()
```

## Sweep a shape

Use `world.castShapes(queries)` or `session.castShapes(queries)` to check clearance without advancing time. In `simulate` and `trace_game`, supply 1–32 queries as `casts`. Each sample returns `castHits` in input order. Every cast counts against the sample budget.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/prism-lock.json
  npm run -s x simulate '{"steps":0,"casts":[{"verify":true,"from":"pearl","direction":[1,0,0],"maxDistance":200,"exclude":["deck"]},{"from":"pearl","shape":{"type":"capsule","halfSegment":2,"radius":2},"direction":[1,0,0],"maxDistance":200,"exclude":["deck"],"margin":1}]}'
)
```

The ball can travel 29 mm before touching the coral barrier. The upright capsule with 1 mm of extra clearance can travel 30 mm. Both queries exclude the supporting deck to avoid an immediate hit.

Use the same direction, range, origin and filters as [rays](#measure-surfaces-with-rays). Supply `from` to sweep the body's fitted collider at its current rotation. An explicit `shape` overrides the moving geometry while retaining the source position and filters. Without `from`, supply a shape and use a world origin. Optional `margin` expands the probe in every direction.

| Probe type | Dimensions in mm |
| --- | --- |
| sphere | `radius` |
| box | `halfExtents` as three positive lengths |
| cylinder | `radius` and `halfHeight` |
| capsule | `radius` and `halfSegment` from center to either cap center |
| hull | `points` with 1–128 local XYZ coordinates, treated as a convex hull |

Explicit nonspherical probes accept a `rotation` in XYZ degrees, default zero. In local space this rotation is applied before the mount rotation. Cylinders and capsules run along local Z. The hull origin stays at local zero even for asymmetric points.

A miss returns null. A hit gives the nearest body and layer, translation distance, translated probe origin (`center`), a target surface `point` and outward `normal`. Starting in contact or overlap returns `initialContact: true`, zero distance and null point and normal. Otherwise `initialContact` is false.

Both backends share a linear scan. [Rays and shape sweeps](PHYSICS-COVERAGE.md#reproduce-the-query-grid-timing) first measure the distance from the target center to the finite travel segment. Targets outside the combined bounding radii and roundoff allowance skip the detailed intersection calculation. A timed sweep uses the relative path for each target. The separate verification pass still checks all eligible competitors, including those skipped in the hit search.

For two unrotated boxes with zero margin, the query intersects the travel intervals on X, Y and Z. Near a boundary it compares integer ratios to distinguish a tiny gap from a single instant of contact. The reported normal follows the last face entered, with equal entries resolved in X, Y, Z order. The surface point is the center of the shared face patch.

For rotated boxes with zero margin, the [sweep](../src/physics/oriented-cast.ts) intersects travel intervals along up to 15 separating axes. These cover both sets of face normals and every pair of edges across the boxes. Near a boundary the solver compares integer ratios derived from the fitted binary64 edge directions, centers, half widths and travel. It clips the incident face against the target to locate a contact point. The point and unit normal remain floating-point estimates. If the usual support-plane search cannot confirm a miss, the verifier also checks the swept volume using exact projections along face normals and axes perpendicular to travel.

For two unrotated boxes with a positive margin, the query measures distance to the combined box core. The margin creates rounded edges and corners. Sphere–box sweeps solve the path separately across faces, edges and corners in either body order. General convex sweeps, including rotated box pairs with positive margin, use a 96-iteration support query that tightens its gap tolerance for grazing angles. Nonconvergence raises an error. Near grazing contact, floating-point tolerance can affect the reported distance. The sweep holds orientations fixed and covers rigid spheres, boxes and cylinders. It reports contacts without applying impulses. Capsule and hull probes are query geometry only.

#### Sweep against triangles

Set `surface: "mesh"` to test the probe against the evaluated triangles of each rigid target. This works with all five probe shapes. An implicit probe from `from` keeps its fitted collider or compound members. Only the target surface changes. The option is independent of the body’s `contactSurface` setting. Open surfaces are two-sided. A probe entirely inside a closed hollow object can move freely until it touches a triangle.

Compare the two paths through the [ring](../examples/mesh-clearance.json) using a sphere with a 1 mm radius.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/mesh-clearance.json >/dev/null
  npm run -s x simulate '{"steps":0,"casts":[
    {"origin":[0,0,10],"direction":[0,0,-1],"maxDistance":20,"shape":{"type":"sphere","radius":1}},
    {"origin":[0,0,10],"direction":[0,0,-1],"maxDistance":20,"shape":{"type":"sphere","radius":1},"surface":"mesh","verify":true}
  ]}'
)
```

The fitted box blocks travel after 7 mm. The mesh query passes through the opening and reaches the tray after 15 mm. Read `triangle` as a zero-based face number in the target part’s evaluated mesh. The query shares a spatial index with mesh rays. Timed casts use the target’s current center velocity and keep its orientation constant.

With `verify: true`, the order or miss check in `castReport` visits every eligible triangle, including those on the winning part. The pair count can grow quickly on detailed models. The tray example lands on a shared edge, so two triangles have overlapping time bounds. The report gives `order.status: "ambiguous"` and identifies the competing triangle even though both hits belong to the same body. These numerical checks use the same convex support functions as the cast.

#### Predict a moving obstacle

By default each target stays at its sampled pose. Set `durationSeconds` to a positive duration up to 60 seconds to move the probe through `maxDistance` at constant speed. Each target center travels at its instantaneous velocity. A timed hit includes `timeSeconds` measured from the sample. The query leaves the simulation clock unchanged.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/physics.json >/dev/null
  npm run -s x simulate '{"steps":0,"casts":[{"origin":[-14,-26,50],"direction":[0,1,0],"maxDistance":52,"durationSeconds":0.2,"verify":true,"shape":{"type":"sphere","radius":2}}]}'
)
```

The probe heads north as the marble moves east. Their starting paths cross after 26 mm of travel each. Their radii sum to 8 mm, so first contact occurs after 26 − 8/√2 ≈ 20.343 mm or 0.078243 seconds. Omit the duration and the probe misses the stationary marble.

The probe follows the requested path even with `from`. Each compound target member follows its own tangent, including the contribution from the carrier's spin. The estimate ignores future rotation, acceleration, gravity, impacts and changes to animation or controls. Use short horizons and resample during turns. A driven body with zero sampled velocity stays still in this prediction.

To check whether a volume stays clear, use `maxDistance: 0` with a duration and omit `direction`. The probe stays at its origin. The engine ranks target arrivals by time, including when several targets reach the same point. Every hit has zero probe travel. An initial overlap also has zero elapsed time. Moving casts still require a direction and rays still require positive range.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/physics.json >/dev/null
  npm run -s x simulate '{"steps":0,"casts":[{"origin":[-6,0,50],"maxDistance":0,"durationSeconds":0.2,"verify":true,"shape":{"type":"sphere","radius":2}}]}'
)
```

The marble must move 26 mm at 260 mm/s to reach the stationary probe. The report gives `distance: 0`, `timeSeconds: 0.1` and `order.status: "first"`. Shorten the duration to 0.09 seconds and the report gives a verified miss.

The solver subtracts each target's travel from the probe's travel. The hit center and surface point are world coordinates at contact. The verification witness uses the time at the upper bound. For timed casts, a bounded result includes `lowerSeconds` and `upperSeconds`. Use these values to check arrival times even when both distance bounds are zero. A separation gap stays in physical millimeters. Nearly equal velocities can magnify floating-point uncertainty when converting relative travel to probe distance.

#### Stop when a probe changes

Use `stop.kind: "ray"` for a ray list or fan, or `stop.kind: "cast"` for shape casts in `simulate` and `trace_game`. Set `index` to one zero-based slot or `"any"` for the whole batch. Tick zero establishes each slot's starting reading. Every completed tick compares each watched slot with its own prior reading, even between saved samples. The first matching tick wins and ties go to the lowest matching index. This can miss a crossing that occurs entirely within one tick. For moving or turning bodies, use [beam transit detection](#beam-crossings-between-physics-samples) to check between poses.

An optional `withinMm` makes a reading count as a hit only when its distance is at or below that threshold. It leaves the original query range unchanged. For a timed cast this distance is probe travel, so even a future hit on a stationary probe has zero distance. The breakpoint includes the matched numeric index and both raw readings, `previous` and `current`. Either can be null. The final saved sample includes the whole batch and any requested cast verification.

| Phase | First completed tick that matches |
| --- | --- |
| `hit` or `miss` | A watched query currently qualifies or fails to qualify, respectively |
| `enter` | A reading begins to qualify |
| `exit` | A reading stops qualifying |
| `change` | A qualifying hit appears, disappears or switches body, target part or source part |

With `index: "any"`, a single empty slot satisfies `miss`. A fan can have several occupied slots when another one enters or exits. To watch the forward ray alone in this five-ray example, set `index` to 2.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/canal-sprint.json >/dev/null
  node -p "JSON.stringify({...require('./examples/replays/canal-sprint.json'),stride:300,rays:{from:'kart',space:'local',origin:[0,0,-2],direction:[0,1,0],maxDistance:180,count:5,arcDegrees:120,includeSensors:true},stop:{kind:'ray',index:'any',phase:'enter',withinMm:25}})" | npm run -s x trace_game -
)
```

In this replay ray 3 sees gate1 move from 25.72 to 24.71 mm away on tick 250. The trace saves ticks 0 and 250.

For an overlap check at the simulated pose, set `maxDistance: 0` and omit both direction and duration. The marble starts well above this probe. A horizontal extrapolation at tick zero misses it. Under gravity the marble falls into the probe before the first scheduled sample.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/physics.json >/dev/null
  npm run -s x simulate '{"steps":30,"stride":30,"casts":[{"origin":[-14,0,6],"maxDistance":0,"shape":{"type":"sphere","radius":3},"verify":true}],"stop":{"kind":"cast","index":0,"phase":"enter"}}'
)
```

The returned frames include tick zero and the first overlapping tick. The query applies no forces. Filters, disabled sources and game rules can also change a result. A null hit alone does not establish clearance. Check `castMisses` for a positive separation result. A volume can be crossed entirely between two ticks. Use a smaller timestep or a sensor to investigate those transits. With `durationSeconds`, the stop tracks changes in the forecast at each tick.

#### Check a sweep distance

Set `verify: true` on an individual cast to request a second calculation. The Prism Lock example brackets the first hit at 29 mm. Read `bounds` for the distance interval and `overlap` for a separate check of an initial contact.

- With `status: "bounded"`, compare the ordinary distance with `lowerMm` and `upperMm`. The larger absolute difference from either endpoint estimates the worst distance error. A bounded interval can expose a discrepancy with the ordinary query.
- `separatingAxis` is the unit world direction of the supporting plane used for the lower bound. At the lower distance, project the target and moving probe onto this direction to check separation. At the upper distance, check that the world-space `witnessPoint` lies in both shapes within numerical tolerance.
- `status: "unresolved"` reports initial contact, a degenerate basis, roundoff or the 128-iteration limit. These hit bounds concern only the reported collider pair. Read the separate order check to compare other bodies.

The second calculation shares fitted geometry and support functions with the fast query. It works in a basis aligned with travel. Each support point of target minus probe gives a feasible displacement. A triangle spanning the travel axis gives a feasible contact by convex combination. Its parallel supporting plane bounds the earliest possible entry. Iteratively replacing one vertex tightens the interval without reading the original distance, normal or simplex. The requested width is 10⁻⁸ mm of relative travel, tightened to target 10⁻⁸ mm of probe travel for moving probes or 10⁻⁸ seconds for stationary probes. Floating-point precision can impose a larger scale-dependent tolerance. This is a numerical check, outside the Lean proofs. See [reference tests and comparison](PHYSICS-COVERAGE.md#reproduce-the-shape-query-comparison).

#### Check an initial overlap

A hit at zero travel has no preceding separated pose, so `bounds` remains unresolved. A confirmed overlap or touch establishes the earliest possible contact at time zero. The order check can still determine whether another eligible pair shares that time. With `verify: true`, the engine separately checks whether the selected shapes share a point at the sampled pose. For the marble breakpoint above, read `frames.at(-1).castHits[0].overlap`.

| Status | Evidence |
| --- | --- |
| `touching` | The exact comparison is zero. The returned `witnessPoint` approximates the point of contact. |
| `overlap` | `witnessPoint` is a world-space point shared by the target and the probe including any margin, to numerical precision. |
| `separated` | A supporting plane gives positive `gapMm` along `separatingAxis`. The fast hit and second calculation disagree. |
| `unresolved` | The check could not decide. Tangency outside the exact cases can fall here. |

For spheres and unrotated boxes, zero-travel queries near the boundary compare scaled integers before deciding whether to return a hit. This includes combinations of the two shapes and the probe margin. The comparison uses the fitted binary64 centers, half widths and effective radii. The result can differ from a calculation on the original decimal design values. Initial-contact verification also uses this comparison. For nonzero sphere–sphere sweeps close to initial contact, tangency or a contact at the range endpoint, the solver also rechecks the quadratic with integers. It returns the first representable distance at or after the first root along the supplied normalized direction. The independent numerical bounds can remain unresolved near tangency. The [unrotated box checks](../verification/README.md#aligned-box-entry-at-floating-point-boundaries) use integer comparisons for close calls. The [rounded box checks](../verification/README.md#rounded-box-entry) handle positive clearance margins and sphere–box pairs in either order when the box axes match the world axes. Other nonzero sweeps use the numerical entry solver.

When present, `exact` gives the signed residual as `numerator` (a decimal integer string) divided by two to the power `denominatorPower`. A negative value indicates overlap, zero indicates touching and a positive value indicates separation. For two sharp boxes, the residual is the largest signed interval gap in mm. With a positive combined rounding radius, it is the squared distance between the cores minus the square of that radius in mm². Read `gapMm` for a conservative distance on a separated result. Witness coordinates and normalized axes remain floating-point estimates. See [the rational proof and boundary tests](../verification/README.md#static-contact-at-a-boundary).

For other pairs, the second calculation intersects a line with the convex set of translations that produce contact. It searches from both directions and requires feasible translations on opposite sides of zero after roundoff allowances. Interpolating their target points with the same weights that yield zero translation gives a point in both shapes by convexity. This checks the selected pair only. The point can lie inside a solid and should not be used as a surface normal or an impulse location.

#### Check the first obstacle

For a verified hit in `simulate`, `trace_game` or the SDK method `castReport`, read `castHits[i].order`. The lower-cost `castShapes` method only checks the selected pair. The first Prism Lock query above finds the coral barrier at 29 mm. The order check separately tests the other five eligible collider pairs.

| Status | Meaning |
| --- | --- |
| `first` | The selected contact interval lies within range. All other eligible pairs remain separated through its upper endpoint. |
| `ambiguous` | Another pair's interval overlaps the selected interval. Exact ties retain the ordinary query's deterministic selection. |
| `earlier` | A competing interval ends before the selected one begins. The ordinary hit is left intact so an agent can diagnose the disagreement. |
| `unresolved` | The initial contact lacks a shared point or exact confirmation, the interval cannot be bounded within range, or a competing pair cannot be resolved. |

The check excludes only the exact source and target members that produced the hit. The count `others` includes sibling colliders. On success, `limiting` describes the smallest separation bound among competitors if any exist. If separation fails, `competitor` identifies the first pair without a positive gap and gives its own distance check. For simultaneous initial contacts, read `competitor.overlap` for the second geometric check. A conflict report need not enumerate every tie or locate the earliest competing body. Treat only `first` as confirmation of a unique first obstacle. The status checks the collider identity independently of the fast distance estimate. Use `bounds` for the distance interval.

#### Check a clear path

With `verify: true`, a missed sweep still returns null in `castHits`. Read the corresponding `castMisses` entry on a simulation frame or game trace sample. In a live SDK world or session use `castReport(queries)` for both arrays. The original `castShapes(queries)` returns only hits. The report omits `castMisses` when there are no verified misses. Within that array, hits and unchecked misses have null entries.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/prism-lock.json >/dev/null
  npm run -s x simulate '{"steps":0,"casts":[{"verify":true,"from":"pearl","direction":[1,0,0],"maxDistance":20,"exclude":["deck"]}]}'
)
```

This shorter path checks six collider pairs. Only `status: "separated"` reports a positive numerical lower bound on clearance.

| Status | Interpretation |
| --- | --- |
| `separated` | Every eligible pair has a separating plane across the complete segment. The smallest lower bound is `gapMm`. Its `separatingAxis`, body and optional compound member names identify the limiting check. |
| `unresolved` | At least one pair lacks a confirmed positive gap. The report names the first such pair. |
| `empty` | No pair survived the query filters. Check exclusions, layers and sensor settings. |
| `disabled` | The selected source body is disabled. |

The second pass uses the same pose, filters and compound members. It first tries the axis between centers at closest approach, then examines support planes from both directions of travel and their transverse projections. For each candidate axis, subtract the target's maximum projection from the probe's minimum projection at both endpoints, including any margin. The smaller result, reduced by a floating-point allowance, bounds separation along the entire segment because the translation is linear. The smallest reported bound need not identify the geometrically closest object. Each pair may use a different axis. The result covers the current fixed orientations and target poses only.

## Driven contacts

The standalone Rust host drives animated boxes, spheres and cylinders with prescribed linear and angular velocities. The driver has infinite mass. The solver uses velocity at the contact point, including angular velocity crossed with the offset from the center. In animated dynamic scenes the host uses entry timing with CCD by default. Disabling CCD can miss fast impacts. Dynamic primitives can share [fixed or animated triangle surfaces](../native-agent/README.md#collide-with-a-triangle-surface) with walkers.

In the standalone Rust player and WebAssembly build, a walker can push a dynamic body. The controller first casts the requested motion against the starting poses. When a load blocks horizontal travel, the controller saves the rejected displacement. After each rigid drift it casts that interval’s share of the displacement again against the updated obstacles. The walker can advance into the space vacated by the load before the solver calculates the next contact impulse. Side contacts see the commanded horizontal speed plus platform transport. Vertical contacts use the resolved vertical displacement per interval. The default drive has unlimited force. Crate mass changes the impulse needed to reach the motor speed. Enable a [finite motor](../native-agent/README.md#limit-walking-force) to allow recoil. The second cast leaves any existing overlap to the solver. It cannot recover from arbitrary crushing. Increase substeps for fast motion or simultaneous changes of direction. The SDK's separate walker orchestration has no parity guarantee for mixed scenes.

[Harbor Porter](../native-agent/README.md#ride-and-push-a-crate) exercises ferry transport and contact rules. A frictionless variation checks that crates of 1, 3 and 8 kg receive impulses of 50, 150 and 400 kg·mm/s respectively and coast 10 mm in 0.2 seconds after release.

With a motor the drive moves its horizontal velocity toward the input target by at most `1000 × maxForceN × dt / massKg` mm/s per controller interval. The limit applies to the length of the change, including braking and diagonal input. A fixed wall cancels the inward component. A dynamic contact uses the motor's inverse mass in the shared impulse solver. Changes in horizontal velocity carry into the next interval. Reset and disable clear momentum. Jumping, vertical support and rotation remain controller decisions. This model does not conserve momentum for the whole scene under motor drive or support.

For an isolated horizontal collision, a stationary crate of mass M struck at speed v by a walker of mass m receives impulse `J = (1 + e) v / (1/m + 1/M)` at restitution e. The [replay tests](../native-agent/tests/stdio.rs) check the impulse and measure crate speed from displacement after release for nine mass and restitution pairs. With m = 2 kg, M = 8 kg, v = 50 mm/s and e = 1, the walker rebounds at 30 mm/s while the crate moves forward at 20 mm/s.

The sustained push test removes floor friction and applies 2 N through a 2 kg walker to a 3 kg crate. After impact and before the speed limit, the expected acceleration is 400 mm/s². At 10 ms per tick the speed increases by 4 mm/s and the second difference of crate position is 0.04 mm. Tests check both quantities and face separation at 1, 2, 4 and 8 substeps per tick. A separate run holds the load against the dock through tick 350 with scoring disabled. First contact and arrival times can still depend on the interval size.

Keys and loop boundaries divide the physics substep. The solver uses a constant velocity and shortest quaternion arc per segment, subdividing long authored turns to preserve revolutions. Impact timestamps refer to the original tick. Curved tracks are approximations. Increase substeps for easing and compound rotations. Use continuous paths with matching loop endpoints because abrupt changes can sweep the collider rapidly across the scene.

[Return paddle](../native-agent/README.md#drive-a-rigid-body) has a 5 mm gap and 1000 mm/s approach speed. With restitution one and a stationary 1 kg marble the impulse is 2000 kg·mm/s. The marble travels 30 mm in the remaining 15 ms. The [CLI test](../native-agent/tests/stdio.rs) also rotates the paddle through 90° and 360°. At radius 8 mm, first contact occurs when 8 cos(θ) = 3 mm. The predicted closing speed is √55 times angular speed in radians per second. The [GLB test](../tools/native-physics-parity.mjs) checks both objects at impact, reversal and tick end in an independent player.

## Walking characters

The SDK uses one [Rust movement controller](../portable/rigid/src/walk.rs) for native and Rapier worlds. It handles analog movement, ramp following, wall slides, clearance above steps, jump arcs, ceiling hits, steep descents and ground snapping. Ballistic jumps split at the apex and fall for the remaining time after a ceiling hit. The legacy semi-implicit mode remains available for older recordings.

Rust callers supply a shape cast to `Command::advance`. Return the first opposing hit with its fraction of travel, unit world normal and a stable contact ID. The result includes the new center, vertical speed, step and blocking flags and a support ID. Check `grounded` separately because a steep surface can be observed without supporting the character.

The [SDK adapter](../src/physics/walk.ts) uses `walk_v1` through the native addon or WebAssembly. It caches up to 20 cast replies per movement segment and passes the same segment inputs back to Rust as each reply arrives. Each query runs once. The SDK supplies collision geometry, support metadata and platform paths. The shared Rust `walk_push_v1` kernel uses relative travel, contact normal, cast fraction and inset distance to separate the push from the ride. The [standalone Rust player](../native-agent/README.md#walk-and-search-for-a-jump) supplies primitive shape casts and [fixed and animated triangle surfaces](../native-agent/README.md#move-a-triangle-surface) as well as [animated primitive platforms](../native-agent/README.md#ride-a-moving-platform) for walkers. A rotation carries supported riders. Translating, rotating and tilting platforms can push bystanders in the standalone player.

The standalone player keeps a local triangle tree and transforms candidate faces into the walker’s frame. The bound includes offsets from the mesh reference frame. Walking, reseating and obstacle tests share a 200,000 candidate limit per walker per movement segment. A platform can carry a rider under a higher floor of the same mesh. Turning mesh obstacles use sampled overlap, so sharp edges and grazing contacts can be missed. Shape sensors still see the proxy.

After each walk and carry step, a reverse sweep checks the motion of animated obstacles. It detects obstacles that cross the entire walker in one substep.

- A translating obstacle pushes the walker along the normal of a vertical face, even when the obstacle also moves vertically. The controller then rechecks ground support.
- A gate turning about the vertical axis can push upright cylindrical or spherical walkers with a vertical face. The controller maps the walker into the gate’s initial frame and sweeps short chords, splitting cumulative yaw to at most half a degree per chord. The push follows the face normal at the midpoint of contact, scaled to maintain final clearance. Rotation can come from an animated parent. A step key skips the intervening angles. The controller limits the subdivision tree to 4096 nodes and 24 levels per obstacle per interval.
- For a box walker, yaw changes the projected width against the gate face. The controller holds the authored box orientation fixed in world coordinates and uses the same contact calculations as the native rigid solver on both backends. It samples overlap at each short arc endpoint, further splitting when estimated gate travel exceeds half the smallest box half-extent. This limits penetration for thin walkers. It does not guarantee detection of grazing contact.
- A [diagonal lift](../verification/diagonal-lift.mjs) transports the walker horizontally only for the fraction of the sweep after touchdown. Only the vertical correction contributes to `distanceMm`. When an unobstructed ballistic fall meets a flat deck rising at constant speed, the shared Rust `walk_lift_v1` calculation recovers the initial gap and solves `gap = (deckSpeed - initialSpeed) × t - gravity × t² / 2` with signed Z velocities. It restores the walker to the contact height before sweeping the remaining ride. Only the upward motion left in the **contact substep** counts as a push. Later substeps carry an already supported rider, so changing substeps can change a distance-triggered rule even when the landing position agrees. The [walking tests](../tests/walk.test.ts) check two initial clearances at one, four and eight substeps. Rotating surfaces, blocked paths, near contacts within the grounding tolerance and legacy semi-implicit flight retain discrete handling. The formula refines a detected contact and cannot recover an edge missed by the original sweep.
- A vertical translation can catch an airborne walker on a rising flat deck or push it down under a flat ceiling. Landing resets vertical speed and reports support. A descending ceiling cancels upward speed and preserves a fall until landing. A gap exactly as tall as the character permits contact on both sides. A narrower gap raises a trapped-character error.
- The walking controller splits a solver substep at position and rotation keys on collision-compatible animated solids, including inherited keys and animation loop seams. The [reversal tests](../tests/walk.test.ts) cover an out-and-back gate, a path around a walker and a lift that catches a walker before returning within one tick. The controller divides movement time among the intervals and applies a jump request only once. Rigid bodies still advance at the configured solver resolution. Extra intervals can affect the legacy semi-implicit flight mode.
- [Pitch and roll](../verification/tilting-platform.mjs) can push a walker during rotation, including simultaneous translation. The Rust `walk_turn_v1` kernel resolves sampled overlap vertically for walkable faces and ceilings whose downward normal component is at least √½. It resolves steeper walls horizontally. Each correction is checked against other obstacles. Support is checked again after the turn, since the lifting face may have moved away. This is a kinematic correction and does not transfer angular momentum. The SDK and Rust host subdivide turns on a binary time grid. Each sample can affect the result near a change of supporting face.
- The sweep uses the chord between successive samples. It excludes purely translating sloped push faces and simultaneous multi-body constraint solving. Use continuous tracks. A discontinuity can produce an artificial sweep, and curved motion within a key interval can be missed. More than 1024 walking intervals in a single solver substep raises an error.

The [rotating gate tests](../tests/walk.test.ts) place a walker of radius 2 mm at a radius of 10 mm from the gate pivot. The gate half-width is 1 mm. First contact occurs at `acos(3/10)` radians. After contact the center stays 3 mm from the gate midplane. For a frictionless slide, the distance along the gate increases by 3 mm per radian from `sqrt(10² − 3²)` at contact. The test compares both coordinates against this prediction for quarter turns in both directions and one full turn, each completed within a single tick. For a 6 × 3 mm rectangular footprint, the independent clearance check uses the projected half-width `3 |cos δ| + 1.5 |sin δ|`, where δ is the gate angle relative to the box. The 0.002 mm check applies to these fixtures. Thin obstacles and grazing contacts can still require finer substeps.

For a numerical check, the [fast lift test](../tests/walk.test.ts) starts with a 5 mm gap, a deck moving up at 2400 mm/s and a stationary walker accelerating down at 1000 mm/s². The first positive solution of `2400t + 500t² = 5` predicts the support event at substep `ceil(t × substeps / 0.01)`. The test also checks the landing rule and the final center height of 31 mm. At a mesh seam, hits with matching normals and distances within one billionth of the probe bounding radius favor the lower triangle index. This keeps the region stable between the initial sweep and subsequent support probes.

Add `walk` to a solid kinematic assembly part. The character keeps its initial orientation and uses its fitted collider. Attach visual parts to it as children. Provide downward Z gravity and a starting pose clear of solid overlaps. Do not add a transform track or parent the character to another body.

```json
{
  "type": "kinematic",
  "shape": "cylinder",
  "walk": {
    "speed": 60,
    "stepHeight": 3.1,
    "snapDistance": 3.1,
    "maxSlope": 34,
    "jumpSpeed": 118
  }
}
```

Only horizontal speed is required, in mm/s. Step height and snap distance are in mm and default to zero. The slope limit defaults to 45 degrees from horizontal. Set jump speed in mm/s. Zero disables jumps. An upright cylinder or box gives the character a flat base.

```ts
const world = await openPhysics(frame)
try {
  for (let tick = 1; tick <= 117; tick++) {
    world.moveCharacter('pip', { x: 1, y: 0, jump: tick === 58 })
    world.step()
    const state = world.characters()!.pip
    if (state.stepped) console.log(tick, state.ground)
  }
} finally {
  world.free()
}
```

The last command for each character sets the next tick's input. Each axis ranges from −1 to 1. Diagonal commands have a combined magnitude cap of one. No input leaves gravity and platform motion active. A jump request applies once on the first substep if supported. Reset clears queued input and vertical speed. Disabling a character pauses it.

The default `walk.flight` mode is `ballistic`. During free flight the controller advances height by `v₀ Δt + g Δt² / 2` and speed by `g Δt`. When the vertical speed changes from positive to negative within a substep, the controller checks the path up to the apex and back down. A ceiling cancels upward motion at the estimated impact time. For a rise of `h`, the controller uses `t = 2h / (v₀ + √(v₀² + 2gh))`, then sweeps the fall from rest over the remaining time. A short jump can hit a ceiling and return to the floor within one substep. In that case `blocked` records the impact, but a support watch compares only the two endpoints of each controller interval. Horizontal travel still precedes vertical travel. Steps, slopes, platform motion and contact tolerances can affect landing times.

Older scenes without a mode also use the new default. For recordings that depend on previous event timing, set `"flight":"semiImplicit"` inside each affected `walk`. That mode uses the final speed for the entire substep. For example, the original Tide Dial replay wins on tick 122 with that setting and tick 123 with ballistic flight.

Set `contactSurface` to `"mesh"` on a fixed or animated box proxy to let characters stand on its triangles. Keep the walker itself a fitted primitive. The controller uses the [mesh cast index](#sweep-against-triangles) for horizontal travel, ground checks, step clearance and riding a platform. In [Skywell](GAME.md#skywell), one mesh defines both the incline and the opening. A walker can cross the seams between the triangles, climb the incline and fall through the opening.

Multiple levels can share one animated mesh. When carrying an upright rider, the controller looks for support below the predicted center and checks that the mesh leaves room at the resulting pose. If the rider no longer fits as the deck tilts, the step reports a trapped character. These are sampled checks. Use smaller substeps for rapid motion. The [stacked deck tests](../tests/mesh-walk.test.ts) exercise translation, pitching, jumping and loss of headroom on both backends.

Both solvers use the same shape sweep against enabled rigid solids with matching filters. Each substep checks support, resolves up to four horizontal slides or ramp adjustments, then checks vertical travel. A step requires head clearance, a clear raised traverse and a walkable landing. Ground snap follows short drops while supported. A fall onto a steeper face slides downhill until another surface blocks it. A moving platform carries its rider while the surface remains walkable. Multiple characters resolve in body name order.

After each walking substep, the controller tracks a point on the supporting plane below the rider in the supporting collider’s local coordinates. On pitch or roll it sweeps vertically to fit the upright shape to the tilted surface. Slopes above the walking limit release the rider. The rider stays upright with unchanged world orientation. On takeoff the rider stops following the platform, with no additional launch velocity. [Tide Dial](GAME.md#tide-dial) demonstrates a full revolution and a timed jump.

The controller samples the animated pose, including ancestors, and sweeps chords against other solids at their sampled poses. It splits a chord if authored rotation exceeds 45° or the midpoint deviates by more than five controller skin widths. It stops at the first blocking hit and sets `blocked`. A path exceeding 1024 chords or 16 subdivision levels raises an error. Use continuous tracks and choose enough substeps to resolve tight turns. Chord tests approximate curved travel and can miss events between samples, particularly discontinuous tracks and independently moving obstacles.

Read `characters` on simulation frames, session snapshots and game trace samples. Tick zero initializes the state before the first ground check. Each entry reports `grounded`, supporting body `ground` or null, controller `verticalSpeed` in mm/s, and whether a step up or obstruction occurred during that tick (`stepped`, `blocked`). For mesh support, `groundTriangle` is the zero-based face index in the evaluated mesh of `ground`. It is absent in the air and on primitive colliders. For example, in the [Skywell replay](GAME.md#skywell) faces 2 and 3 form the ramp, and faces 10 and 11 form the landing. Use `observe` to measure full world velocity, including ramps and platform travel. Use [game replay](GAME.md#beacon-steps) to author input through CLI or MCP. Plain `simulate` applies no walking commands.

When an animated solid pushes a walker, `characters[entity].pushes` contains one record per source body for that tick. Call `world.walkPush({entity:"player",source:"gate",minDistanceMm:10})` after stepping to read the first qualifying record. Both APIs return independent copies. The log clears on the next tick. It survives rule actions that reset the player during the trigger tick.

Each record names the walker and obstacle in `entity` and `source`. The one-based `firstSubstep` and `lastSubstep` delimit the applied corrections. `deltaMm` sums world-space XYZ corrections and `distanceMm` sums their lengths. A rotating gate can produce much more travel than the length of the net displacement. These measurements exclude walking input, gravity and normal platform carry. They measure kinematic displacement and have no force or impulse units. [Walker push rules](SANDBOX.md#walker-pushes) can use the distance as a threshold.

Use a [walking support](SANDBOX.md#walking-support) stop in `simulate` or `trace_game` to catch a transition between saved frames. For example, `{"kind":"support","entity":"pip","phase":"end"}` catches takeoff. In the SDK, pass `supportWatches` to `openPhysics` using the same fields without `kind`. Read `world.supportChange(index)` after each step. Each zero-based watch returns its first match that tick or undefined. The event records the one-based substep and the supporting body and optional triangle after entry or before exit. The snapshot shows the completed tick. The controller compares support at each controller interval boundary, including internal animation keys. A region crossed entirely between those samples can be missed. Several transitions can share the same solver substep index.

The controller prescribes a kinematic pose. Forces and impulses still require a dynamic body. Use the controller's ground state to identify support, since two kinematic or fixed bodies can have no solver contact pair. Crushing, automatic recovery from penetration and three-dimensional route planning remain outside this controller. An overlapping solid can cause a walking query to fail. Keep moving obstacles clear of the character between samples and choose substeps appropriate to their speed.

## Rigid sensors

Set `sensor: true` on a fixed, kinematic or dynamic body. Its fitted box, cylinder or sphere detects other enabled nonsensor rigid bodies when both layer masks agree. The solver applies no contact impulses to the sensor. Gravity, joints and forces can still move a dynamic sensor. Use `collidesWith` to exclude scenery such as a supporting floor. Sensors ignore cloth and other sensors. Fiber solid contacts cannot target them.

A live physics world or game session exposes `sensorState()`. It returns undefined without sensors. Otherwise it returns the latest completed tick's `overlaps` as [sensor, other] pairs and `events` as records with `sensor`, `other`, `phase` (begin or end) and one-based `substep`. Tick zero starts empty. Initial overlap emits begin on the first step. Disabling or filtering out an overlapping body ends the pair on the next step. Resetting between ticks never sweeps through the intervening space.

Both backends check authored substep endpoints and exposed solver subdivisions. They sweep relative translation for fixed orientations. Turning bodies follow the same [pivot and rotation model](#beam-crossings-between-physics-samples) as beams. Either body can be the sensor.

- A sphere uses the [beam crossing method](#beam-crossings-between-physics-samples) with a segment of zero length and a finite radius.
- Two boxes, two cylinders or a box and cylinder use a [bounded search](../src/physics/rotation-sweep.ts). It encloses their relative motion by taking the convex hull of the endpoint differences and expanding it by the maximum deviation from a straight path. For each body with bounding radius R measured from its pivot and turn θ in radians over the interval, that deviation is at most Rθ²/8. A hull clear of the origin rules out contact. Otherwise the detector checks the actual shapes halfway through the interval and subdivides if needed. It raises an error if it exhausts the search budget.
- A fast transit can emit begin and end in one substep. Events track a single transition pair per actor and sensor per substep. They do not count multiple passes or give exact entry times. Increase `physics.substeps` or shorten `dt` for fast dynamic turns, curved pivot paths and bounces. A kinematic trigger that sweeps through the same actor twice in a 360° turn can still emit only one begin and end pair in a single authored substep.

In the [native rebound test](../tests/sensors.test.ts), a sphere with radius 1 mm starts at x = −5 mm and moves at 2000 mm/s toward a wall. It reaches a beam at x = 0 after 4 mm of travel, 20% through a 10 ms tick. It bounces back beyond the trigger by the end of the tick. The beam reports the outbound fraction, the sensor emits one begin and end pair and the final overlap list is empty.

The [sensor tests](../tests/sensors.test.ts) include a narrow transit at 17° during a 90° turn, a 0.001 mm near miss and two moving rectangles checked independently on all four planar face normals. The [compound tests](../tests/compound.test.ts) distinguish a point on a child’s 6 mm circular path from one on its endpoint chord. They also check a vertical scanner rotating about a dynamic assembly’s center of mass. These are numerical regression checks.

The `simulate` and `trace_game` samples include this state as `sensors`. Events belong to the sampled tick only. Use a sensor stop to catch a specific crossing even with sparse output. The returned frame is the completed tick, with the matching substep in the breakpoint. Sample budgets reserve room for each sensor and nonsensor pair allowed by the filters, including potential rule changes, including two transitions per substep.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/signal-run.json >/dev/null
  node -e 'console.log(JSON.stringify({...require("./examples/replays/signal-run.json"),stride:60,stop:{kind:"sensor",entity:"pad1",other:"disc",phase:"begin"}}))' | npm run -s x trace_game -
)
```

The [Signal Run replay](GAME.md#signal-run) stops at tick 109. Sensor state records the overlap before the scoring rule hides the pad. Ray and shape queries skip sensor targets unless `includeSensors: true` is requested. Path planning ignores them, so agents must still account for any game rules that make a trigger hazardous.

## Collision layers

Assign a `layer` and an optional `collidesWith` list to any fixed, dynamic or kinematic body. The same fields work inside prefabs. For example, two runners can share a platform and pass through one another.

```json
{
  "floor": { "type": "fixed", "shape": "box", "layer": "terrain" },
  "red": { "type": "dynamic", "shape": "sphere", "layer": "runner", "collidesWith": ["terrain"] },
  "blue": { "type": "dynamic", "shape": "sphere", "layer": "runner", "collidesWith": ["terrain"] }
}
```

- The layer defaults to `default`. Omitting the list accepts every layer. An empty array rejects every layer. Both bodies must accept the other's layer for a collision to produce an impulse or a contact.
- Up to 16 distinct layers can occur in the expanded world. Names follow object identifier rules. Every name in an allow list must appear as a body layer. Duplicates and misspellings fail validation. Layer names stay global across prefab instances.
- Filters affect rigid and cloth contacts. Gravity, springs, controller inputs, scripted impulses, proximity sensors and visibility operate independently. Keep the floor in the allow list to prevent an object from falling through it.
- In a live SDK world, call `world.setCollisions('red', [])` to pass through every body, or `world.setCollisions('red')` to restore the authored list. A change immediately drops rejected contacts from `contacts()`. The next integration step resolves newly allowed contacts. Resetting a pose or toggling a body preserves the override. Reopening the world restores the scene configuration.
- A custom backend receives an unsigned 32-bit `groups` value on each instance. Membership occupies the high 16 bits and the filter occupies the low 16. Use `canCollide(a.groups, b.groups)` before solving and implement `setGroups(index, groups)` for updates. The Rapier adapter wakes sleeping dynamic bodies on changes so a removed support can release a resting body. Frequent changes in large sleeping worlds can increase simulation work.

See [Prism Lock](SANDBOX.md#change-collisions-during-play) for live switches, a winning recording and agent debugging.

## Compare solvers

The [Switchback scene](../examples/marble-run.json) uses the native solver. Run these commands in a temporary project from the studio directory.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/marble-run.json
  npm run -s x simulate '{"steps":120,"stride":10}'
  npm run -s x simulate '{"backend":"rapier","steps":120,"stride":10}'
)
npm run -s physics:bench
```

The override applies to one call. Movies default to the scene's physics setting. Pass a simulation capture to replay its physics overrides. The top-level movie backend option selects the renderer. See [measurements](PHYSICS-BENCHMARK.md).

Both native (`agentic3d-rigid-v2`) and Rapier support dynamic, fixed and kinematic spheres, boxes and cylinders. A cylinder's radius uses the larger local X or Y half-extent. Height follows local Z. For a dynamic solid cylinder, the native solver uses axial inertia mr²/2 and transverse inertia m(3r² + height²)/12.

Native sphere-to-cylinder contacts use the circular side, cap or rim directly. Parallel cylinders use overlapping discs and axial intervals. Contacts with a single box face use the exact supporting feature when the cylinder projects inside the face. More complex cases use inscribed prisms with exact cap planes. Box edges use 128 sides and skew cylinder pairs use 64 sides per cylinder. Maximum radial shortfalls are 0.0302% and 0.121% respectively. Grazing contacts can be missed and normals can change abruptly near facet boundaries.

Box pairs use 15 separating axes followed by face clipping or closest edge points. Nearly coplanar faces take priority over isolated edge contacts within 0.6% of the smallest half-extent. For speculative corner support the solver also caps this gap at the distance fallen from rest under gravity in one integration substep, with a numerical floor of 2e-8 mm. Each contact transfers linear and angular momentum. The solver distributes load across resting faces before friction. It checks body pairs directly and targets small scenes. Tall stacks, large mass ratios and prolonged sliding can accumulate drift.

With CCD enabled, predicted travel includes box and cylinder rotation and moving obstacles. Subdivision targets 35% of the sphere radius, the smallest box half-extent or the smaller of cylinder radius and half-height. Above 512 subdivisions, including extra splits, a step fails explicitly.

### Hidden rigid crossings

By default, if a dynamic member of the pair has CCD enabled and both endpoints are separated beyond contact tolerance, the native solver checks motion between samples. It splits at the earliest detected entry, solves contacts and checks the remaining time again. Playback and impact capture share the same splits.

| Pair | Between-sample test |
| --- | --- |
| Sphere and sphere | Closest approach for linear paths and stationary points of squared distance for constant acceleration |
| Sphere and fixed or translating mesh | Search the triangle tree or terrain grid within the sphere’s travel bound. Solve distance to each face plane, edge line and vertex, then check each candidate against the finite triangle |
| Box or cylinder and fixed or translating mesh | Intersect the times when the body overlaps each triangle projection. Use the face normals and edge cross products from the discrete contact solver |
| Sphere and box | Split the relative center path at face planes in box space. Test distance to the nearest face, edge or corner on each interval |
| Box and box | Find times when projected extents meet on each separating axis. Accept the earliest candidate with overlap on every axis |
| Sphere and cylinder | Follow the center relative to a cylinder expanded by the sphere radius, including the rounded rim |
| Parallel cylinders | Add their radii and half-heights, then test the relative center against the resulting cylinder |
| Skew cylinders | Intersect overlap intervals on the separating axes of the same two 64-sided prisms used for discrete contacts |
| Box and cylinder | For a cylinder axis parallel to any box axis, expand the circular base by the box cross section and add the axial half-extents. For other orientations use support planes from the box faces, projected edges, corners and cap intersections |

Boxes and skew cylinders share an [interval solver](../src/physics/contact.ts). Linear motion clips a single time interval. A curved path can enter a projected slab twice, so the solver keeps both spans and isolated tangencies. Skew cylinders keep their rim phase aligned with the common perpendicular. A grazing contact on an ideal circular surface can fall outside the inscribed prisms.

For round cylinders paired with spheres, aligned boxes or parallel cylinders, the [cylinder solver](../src/physics/cylinder-crossing.ts) computes a supporting plane from the nearest feature. For a tilted box the solver projects the part of the box between the caps into the radial plane. It checks candidate separating directions against the full box and round cylinder. The solver advances to the earliest point on the quadratic path that can touch the separating plane and recomputes the gap. An unresolved search after 96 iterations raises an error. Reduce the timestep or increase substeps if that happens.

The continuous tests support translation under constant acceleration. A cylinder can spin about its own axis. Straight translation includes driven colliders with an offset from the pivot. The [arc solver](../src/physics/arc-crossing.ts) checks both driven and dynamic rotations for all six primitive pair types. Either or both bodies may rotate, including under torque. Dynamic compound members follow the aggregate pose and use the distance from their own center to the aggregate center in the motion bound. For cylinders with changing axes or orbiting centers, the search follows the same round parallel and faceted skew models as the contact solver. It [bounds rim motion](../verification/README.md#rotation-bounds) and subdivides where the model can switch. The switch can introduce a brief contact near parallel alignment. Pairs already touching at the start use the ordinary solver. Floating-point rounding can affect near tangencies.

In `profile.diagnostics`, `sphereSplits` counts extra subdivisions involving a sphere, `boxSplits` counts two boxes and `cylinderSplits` counts cylinder pairs and box–cylinder pairs. For mesh impacts the moving primitive selects the split counter. The ordinary pair counters cover discrete passes. The Lean sweep certificate currently applies to sphere pairs. The [Z3 checks](../verification/README.md#first-contact-between-samples) exercise the six primitive pair paths. A separate [Z3 comparison](../verification/README.md#fixed-triangle-mesh-crossings) checks 192 translating paths against fixed triangles. Mesh impacts still lack Lean geometry certificates.

#### Resolve at first entry

Set `physics.contactTiming` to `"entry"` with `physics.backend` set to `"native"` when an impact can trigger another impact within one tick. For a separated pair with CCD enabled on at least one dynamic body, the solver also checks for entry when the predicted endpoint overlaps. At the earliest detected entry it advances the whole scene, resolves impulses and searches the remaining interval using the new velocities. Omit the field to preserve existing endpoint behavior. Rapier rejects this option.

For repeated drops, entry timing can resolve an impact before the resting cutoff suppresses a small bounce. The [five-second rebound tests](../tests/repeated-rebound.test.ts) compare the vertical motion of spheres, boxes and cylinders with a geometric series of flight times. Each outgoing normal speed equals the incident speed multiplied by the restitution coefficient. The tests also cover 4 ms flights with lateral motion sampled every 10 ms.

When two translating primitives start in contact, entry timing checks for separation followed by a return. The solver projects relative motion onto the initial contact normal. If the projected excursion clears the 1e−7 mm tolerance plus initial contact depth and the return sweep or endpoint manifold confirms contact, it splits at maximum projected separation and searches again from there. This subdivision counts toward the shape split counters and produces no impact witness by itself. A return precisely at the end of the interval uses the endpoint contact solver. For a translating mesh the solver uses the starting contact patch and can schedule a subdivision when the body would return to the support plane. The next sweep tests the finite triangles, so leaving the edge need not produce a second impact. Angular surface travel below 1e−10 mm is treated as negligible in entry mode. Smaller excursions can still settle early.

When a rotating pair starts at the contact boundary, entry timing probes the whole pair for a clear pose before searching for a return. Probe times double from 2⁻²⁰ through 1/2 of the proposed interval. The first clear pose starts the usual arc search. Penetration beyond the contact tolerance before separation leaves the pair with the discrete solver. The [rotation tests](../tests/arc-return.test.ts) use the known return angle of a box or cylinder turning against a solid or triangular wall. A brief gap entirely between probes can still be missed. A sustained contact on one face can mask another hit on the same mesh. Use a shorter timestep when these distinctions matter.

Try the [oblique transfer](../examples/oblique-transfer.json) in an isolated workspace.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/oblique-transfer.json
npm run -s x simulate '{"steps":1,"profile":true,"observe":["left","right","target"],"capture":"impact","stop":{"kind":"contact","phase":"begin","pair":["right","target"]}}'
```

The first sphere strikes the second at 2 ms. The second strikes a tilted box at 5 ms. Expect two sphere splits, `impact.seconds` near 0.005 and a final box velocity of [12.96, 17.28, 0] mm/s. The frame lists unique pairs in sorted order. Use the [impulse log](#ordered-impulse-log) for solver order and repeated hits.

Additional splits cost time and can change the integration of forces and constraints throughout the scene. The native solver limits each configured substep to 512 subdivisions. Reduce dt or increase substeps if the limit is reached. Existing overlaps, simultaneous constraints and contacts introduced by position corrections still use the ordinary solver. See the [independent transfer checks](../verification/README.md#interacting-rigid-bodies) for the scope of the timing measurements.

#### Ordered impulse log

Pass `impactLog: {}` to `simulate` or [`trace_game`](SANDBOX.md#debug-a-replay) with either rigid backend. The log covers every simulated tick through the completed stop tick, independent of sample stride. With the oblique transfer scene loaded, run

```sh
npm run -s x simulate '{"steps":1,"impactLog":{}}'
```

Expect two events in one response. Both have a normal impulse of 21.6 kg·mm/s, first between `left` and `right`, then between `right` and `target`. Each event groups the points of one rigid contact manifold with positive compressive impulse. A body can appear multiple times in a tick. Native responses at the same time follow solver traversal order. Rapier orders pairs by collider index, placing a dynamic body first.

Rapier reports fresh force events at the end of each solver interval. The one-based `subdivision` is 1 for an unsplit public substep and increases within a substep during [fast rotation](#fast-rotation-in-rapier). The log uses the available manifold after stepping. Internal CCD solves can be missing or combined. Contact positions use the pre-step pose and local contact points. Approach speeds include angular motion and the platform velocity calculated during that step. Acceleration and earlier impacts inside that substep can change the actual approach speed. Use native entry timing for precise crossing times and native contact audits for verification.

| Field | Meaning |
| --- | --- |
| `tick`, `substep`, `subdivision` | One-based solver indices. Subdivision zero is an impulse through resting faces before drift. |
| `seconds`, `fraction` | Solver time from spawn and fraction of the tick. For endpoint response this can be later than first touch. Use [impact capture](#native-impact-estimate) for a bracketed pose. |
| `pair`, `colliders` | Ordered body names and actual contacting parts. Compound children retain their names in `colliders`. |
| `normal`, `impulseKgMmS` | Normal from the second collider toward the first and reported impulse on the first. |
| `impulseComponents` | Native reports `full` including friction. Rapier reports `normal` only. Tangential velocity can change even when the reported vector has no tangent component. |
| `pointMm`, `points` | World center of pressure weighted by normal impulse and number of manifold points. |
| `normalImpulseKgMmS`, `closingMmS` | Sum of compressive impulses and fastest pre-solve approach among loaded points. |

Filter with `pair` in either order. The inclusive speed range uses `minClosingMmS` and `maxClosingMmS`. The impulse range uses `minNormalImpulseKgMmS` and `maxNormalImpulseKgMmS`. [Sandbox impact rules](SANDBOX.md#impact-rules) use the same bounds. The log includes support reactions. Use a speed threshold above the velocity gained from gravity in a substep to suppress many of them. Sensor crossings, cloth, strand and joint reactions have separate diagnostics.

The response contains `events`, filtered `total` and `nextOffset`. The default limit is 100 events and the maximum is 1,000. To page, repeat the same request at the same revision with `impactLog.offset` set to the previous `nextOffset`. A null offset means the page is final. Replay runs again for each page. For a live SDK world use `openPhysics(frame, {onImpact(event) { ... }})` to stream each response synchronously. The callback receives its own arrays.

### Rolling example

In [Roll and tumble](../examples/rolling.json), a decorated cylinder rolls downhill into six dynamic boxes. Only the drum participates in collision detection for the wheel assembly. The hub and trim follow their parent. The example uses reduced gravity of 800 mm/s² and runs at 180 Hz.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/rolling.json
npm run -s x simulate '{"steps":360,"stride":45}'
npm run -s x render '{"freeze":true,"time":1.38,"width":1280,"height":800,"samples":180,"toneMapping":"filmic","denoise":true}'
npm run -s x movie '{"duration":2,"width":800,"height":500,"fps":30,"samples":40,"toneMapping":"filmic","denoise":true}'
npm run -s x export '{"motion":{"duration":2,"fps":30}}'
```

### Domino example

[Chromatic cascade](../examples/cascade.json) starts only the first of ten tiles moving. The others fall through contact. The fixture uses 240 Hz and reduced gravity of 1,900 mm/s². To compare both solvers, render the chain reaction and export playback, run the following in a POSIX shell.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/cascade.json
npm run -s x simulate '{"steps":480,"stride":60}'
npm run -s x simulate '{"backend":"rapier","steps":480,"stride":60}'
npm run -s x movie '{"width":800,"height":500,"fps":30,"duration":2,"samples":40,"toneMapping":"filmic","denoise":true}'
npm run -s x export '{"motion":{"fps":30,"duration":2}}'
```

## Sampling and replay

`simulate(frame, steps, stride)` returns `{ backend, dt, frames }`. Use a nonnegative integer step count and positive integer stride. Each sample contains `step` and `transforms`, a map of column-major world matrices with translation in millimetres at indices 12–14. Step zero copies the original matrices exactly. The final step is always included once, even for zero steps or a partial stride. Sampling leaves the solver timestep unchanged.

Each sample includes sorted `contacts` pairs of object names. Step zero has an empty list. Native reports contacts encountered within the sampled step, including brief rebounds. Rapier checks current shape proximity within 0.02 mm and positive contact impulses, which also capture brief impacts. Use stride one to capture successive steps. A larger stride omits contacts in skipped steps.

Each call creates a fresh world and leaves the input untouched. For deterministic replay with the same engine build and runtime, restore step zero and use the same scene settings. Body creation follows sorted object names. Later samples can restore visual poses only. Even when velocities are requested, samples omit internal solver state.

### Stop at an impact or motion threshold

Use `simulate` through CLI, SDK or MCP on the [marble and tray](../examples/physics.json). Each command starts at the saved pose.

```sh
npm run -s x simulate '{"backend":"native","steps":120,"stride":120,"observe":["marble"],"stop":{"kind":"contact","pair":["marble","tray"],"phase":"begin"}}'
npm run -s x simulate '{"backend":"native","steps":120,"stride":120,"observe":["marble"],"stop":{"kind":"contact","pair":["tray","marble"],"phase":"end"}}'
npm run -s x simulate '{"steps":120,"stride":120,"stop":{"kind":"physics","entity":"marble","metric":"speedMmS","atLeast":500}}'
```

The contact pair accepts two distinct body names in either order. The first tick with reported contact satisfies `begin`. The first tick without contact after at least one touching tick satisfies `end`. Initial separation never satisfies `end`. These transitions use each solver's contact reporting described above. They resolve whole ticks and can miss shorter transitions within one tick.

In this example both solvers report first contact at tick 12. Native next reports separation at tick 13 and Rapier at tick 14. A stride of 120 returns only the initial and matching frames. With a stop condition, `breakpoint` contains the matching tick and condition or is null if the run finishes without a match. The last frame and any profiling totals include the stopping tick.

Pass `observe` for up to 64 dynamic bodies or walkers. The result includes sampled `motion` and the earliest `peaks` over **every** tick including spawn. Metrics are vector magnitudes of linear speed (`speedMmS`), angular speed (`spinRadS`), sustained force (`forceN`) and its torque (`torqueNmm`). See [sustained forces](#sustained-forces) for exclusions. A physical threshold automatically observes its target, checks from tick 1 onward and includes the measured value in the breakpoint. For the native tray impact the highest speed through contact is 936.08 mm/s at tick 11, even when that frame is omitted. Increasing stride reduces the returned data. It still costs one measurement per observed body per tick.

## Live worlds

Use `await openPhysics(frame)` from the SDK for direct control. It returns a solver with `dt`, `backend`, `step()`, `contacts()`, `transforms()` and `free()`. Apply a center-of-mass impulse with `impulse(name, [x, y, z])` in kg mm/s. Reset a dynamic body to authored motion with `reset(name)`. Toggle collisions and motion with `enable(name, boolean)`. Free the world in a finally block. Use [createSession](SANDBOX.md) for game rules on top of this API.

## Replacing the engine

`src/physics.ts` owns validation, collider fitting, sampling and cleanup. Implement its `PhysicsBackend` interface and change the lazy adapter import in `loadBackend`. The adapter owns initialization, stepping, pose extraction with original scale, and native resource release. Each simulation loads the chosen adapter on demand. Register new names in physicsEngineSchema, shared with the agent command.

## Moving platforms

Set a body's type to `kinematic` and animate the part's position or rotation. The platform follows the first key at time zero. Each solver samples the same animation at the end of every fixed tick. A moving surface transfers momentum to dynamic bodies, including through rotation. An impulse cannot change its path.

Use a sphere, box or cylinder. A track on an ancestor also works when the ancestor has no physics body. Visual children ride along. Kinematic bodies require at least one transform track and cannot descend from another physics body. For an off-center mesh the rotation pivots about the object origin.

Native moves the pivot linearly and rotates at constant angular speed along the short arc between tick poses. The center velocity is the pivot velocity plus ω × r for the current world offset r. For rotating pairs, the solver bounds the deviation from the chord in a fixed separating direction by M Δt² / 8. M sums both bodies’ acceleration bounds. Constant spin contributes angular speed squared times the farthest pivot radius. For free tumbling and applied torque the solver [bounds the derivatives of the midpoint rotation](../verification/README.md#rotation-bounds). The search discards separated intervals and visits the earlier half first. It reports an error after 4096 unresolved subdivisions within one pair query. The [tests](../tests/driven-crossing.test.ts) check entry time, elastic rebound, near misses and replay. Arc entries do not produce quadratic Lean sweep certificates.

Keep per-tick turns below 180 degrees. Use matching endpoints for loops. Discontinuous keys and loop seams can produce high surface velocities because the collider moves through the gap in one tick. Native CCD accounts for obstacle translation and angular sweep in its subdivision estimate. Contacts and trajectories can differ across backends.

### Compound colliders

A fixed, animated kinematic or dynamic body can include several rigid descendants. Give each collider its own visible part. In [Sun Arcade](../examples/sun-arcade.json) the crossbar and two posts form a single obstacle with an open middle. The prefab defines this body.

```json
{
  "bridge": {
    "type": "kinematic",
    "shape": "box",
    "compound": { "near": "cylinder", "far": "cylinder" }
  }
}
```

The root shape always participates. The keys of `compound` name parts in the same assembly or prefab. Use `box`, `sphere` or `cylinder` for each value. Dynamic children also accept a shape with a relative density as described below. Each shape fits that part's own scaled mesh bounds. Offsets and rotations follow the part hierarchy in millimetres. For kinematic bodies, animate the root or its parent. Members must keep a fixed pose relative to the root and cannot have their own bodies, cloth, live fibers or independent animation.

- Use the root ID for contacts, rules, springs, joints, collision filters, enabling, exclusions and `solidContacts`. A compound sensor emits one overlap per other body, even when several parts intersect. Low-level impact and fiber certificates select the specific physical part by ID.
- `world.colliderParts(name)` lists fitted part IDs, primitive types and dimensions. `colliderDimensions(name)` still measures the root primitive. A ray or shape hit returns the root as `body` and a child hit adds `part`. A cast from a compound with no explicit shape sweeps each member by the same displacement. A child probe adds `sourcePart`. A ray from a body uses the root collider center. Queries skip the entire source.
- Route planning checks each obstacle primitive and groups deferred motion by root. Timed planning checks the resulting trajectory. For a floor, use the main supporting box as the root. Each child remains an obstacle.
- Both backends use separate primitive handles internally and sample animated poses on the shared integration clock. Increase substeps for rapid rotations, because each offset member interpolates its own motion between samples. Spinning dynamic assemblies use bounded subdivisions in the native solver.

### Dynamic compound mass

Set the root to `"type": "dynamic"` and give it the total `mass` in kg. The engine distributes mass in proportion to fitted collider volumes by default. Intersecting volumes contribute once per shape. For example, two identical 2 mm cubes with centers 6 mm apart and a total mass of 2 kg have their center of mass halfway between the cubes. The moment about a perpendicular axis through that center is 2 × (2/3 + 3²) = 58/3 kg mm².

To change the balance without changing the shape, set a child to `{"shape":"box","densityScale":3}` in the root's `compound` map. The scale is positive and dimensionless. The root and string entries use 1. Each part gets a fraction of the total mass equal to its volume times its scale divided by the sum of those products. With the second cube at triple density the masses become 0.5 and 1.5 kg. The center moves to 4.5 mm from the first cube and the perpendicular moment drops to 89/6 kg mm².

Use `mass_properties` in the CLI or MCP for 1–64 dynamic root IDs. Pass optional `changes` to preview a patch without writing a revision. The SDK equivalent is `inspectMass(evaluate(scene), names)`. Results include each body's initial world center, local center, total mass, column-major inertia tensor and fitted parts. A missing part scale means 1. For a dynamic compound load, `audit_support` now projects the assembly center unless you supply `centerMm`. Select the supporting geometry separately.

Try a heavier ball in the counterweight example in a temporary workspace. The last command requires Lean.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
node --input-type=module -e "import scene from './examples/counterweight.json' with { type: 'json' }; scene.physics.bodies.beam.compound.ball={shape:'sphere',densityScale:3}; console.log(JSON.stringify(scene))" > "$AGENTIC3D_HOME/weighted.json"
npm run -s open -- "$AGENTIC3D_HOME/weighted.json" >/dev/null
npm run -s x mass_properties '{"bodies":["beam"]}'
npm run -s x simulate '{"steps":4,"stride":4,"certificate":{"tick":3,"mechanical":true,"check":true}}'
```

`world.compoundMass(name)` returns each part's mass, the center relative to the root origin in scaled millimeters and the symmetric 3×3 inertia tensor in root axes as nine numbers. Single colliders and immovable assemblies return null. Local impulse offsets, joint mounts and spring mounts start at the center of mass. A hit on any part acts on the whole body. The [tests](../tests/compound.test.ts) exercise these calculations with an off-axis impulse, overlapping primitives and a rotating assembly.

For a hinge along X, an offset (x, y, z) adds m(y² + z²) to the axial moment. The engine computes the two squares directly to preserve small transverse offsets on long arms. The [compound hinge regression](../tests/joint-audit.test.ts) checks five 1 kg spheres of radius 1 mm. Four sit at x = ±10000 mm and y = ±0.01 mm. The fifth sits at the origin. The expected moment is 5 × 2/5 + 4 × 0.01² = 2.0004 kg mm². Run `TEST_LEAN=1 node --import tsx --test --test-name-pattern="compound hinge" tests/joint-audit.test.ts` to check the tensor and hinge response against the independent verifier.

Rapier uses one rigid body with multiple colliders and keeps dynamic assemblies awake to preserve slow rotations. Native integrates the combined inertia tensor and computes contacts at individual shapes. Use ordinary energy readings for diagnostics or [verify a compound snapshot with Lean](../verification/README.md#compound-mass-and-spring-transfer). The [Counterweight scene](../examples/counterweight.json) combines a box, a rotated cylinder and an offset sphere on one spring. Native profiling and [impact certificates](../verification/README.md#compound-impact-balances) account for all hits on the same assembly together. Select individual contact points by physical part ID. Use `balances: "inertia"` without a pair or point filter to verify the entire collision group, including the member offsets. The [Twin impact example](../examples/twin-impact.json) has two simultaneous hits at tick 12. Scenes with dynamic strands or native cloth cannot include dynamic compounds yet. Walking characters and vehicle chassis require one collider.

### Tidal Crossing

To find pauses automatically, see [timed navigation](SANDBOX.md#time-a-route-through-moving-gates). The low-level `planPath` option `deferKinematic: true` omits kinematic bodies without a requested [forecast](#forecast-a-moving-body) from the visibility graph and returns their names. A caller using this option must check the driven trajectory for contacts. During live play, `session.touching(a, b)` reports whether a pair was in the latest fixed-step contact set before rule actions.

Steer the pearl past two sliding gates to reach the sun. The [scene](../examples/crossing.json) uses only the sandbox rules and the same motion data as the reviewer. Copy these commands into a POSIX shell to test both routes without modifying the active project.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/crossing.json
npm run -s x play '{"inputs":[{"ticks":540,"x":1,"y":0}]}'
npm run -s x play '{"inputs":[{"ticks":120,"x":0,"y":0},{"ticks":540,"x":1,"y":0}]}'
npm run -s x package_game
```

The first route runs into a gate. The second waits one second before moving right and wins. Open the returned HTML locally to play with arrow keys, WASD or the touch stick.

## Agent profiling

On a revision with physics, run `npm run -s x simulate '{"steps":120,"stride":30,"profile":true}'`. The same option works through MCP and the SDK. Default output excludes timing. Setup includes world creation and any backend loading. Step time sums world.step calls and excludes snapshot collection. The profile reads contacts every tick, even between frames. It reports ticks with contacts, the sum of pair counts across ticks and the highest pair count on a tick. Repeated contact over ten ticks contributes ten pair-ticks.

Native world.diagnostics() snapshots cumulative substeps, direct and sweep passes, pairs reaching the distance check and pairs reaching shape tests. Rapier profiles return null for internal diagnostics. At 64 or more bodies with at least 16 dynamic bodies the native solver sweeps bounding intervals along the widest center span. Dense candidate lists fall back to direct iteration. Each correction pass rebuilds candidates in fixed-first order. A correction that creates a new nearby pair can defer it until the next pass, so dense stacks may differ from earlier versions. See [scale measurements](PHYSICS-BENCHMARK.md).

### Fast rotation in Rapier

In an unloaded sphere test, Rapier reduced a 440 rad/s spin to approximately 188.5 rad/s over a 1/240 s interval. Increasing solver iterations left the speed loss in place. The adapter now divides each configured substep into equal solver intervals when the estimated turn exceeds 0.75 radians. For the sphere this produces three intervals. The estimate uses the fastest enabled dynamic body's initial spin plus its predicted speed change from applied torque. It also considers the magnitude of active hinge velocity targets, including game commands. A weak motor with a high target can cause extra work even at low speed. Requests requiring more than 512 divisions in one substep fail with a timestep error.

One fast body affects the entire Rapier world. This preserves coupled motion and can change integration and contact timing elsewhere in the scene. Forces remain active for the original duration. Animated supports sample intermediate times, walkers cover the remaining distance proportionally, and contacts from intermediate steps remain visible. Game logic, sensors, joint watches, springs and strand coupling keep their original sampling schedules. A new collision or position motor can generate an unforeseen speed within a solver interval. Use smaller configured timesteps to resolve such motion.

Inspect `simulate` with `profile:true` or call `world.angularProfile?.()` on a live world. Rapier reports cumulative `extraSteps`, the number of configured intervals divided in `splitIntervals` and the largest number of solver calls per interval in `maxDivisions`. The simulation result exposes these under `profile.angular`. These counters exclude Rapier’s internal CCD work.

Run `TEST_CHROME=1 node --import tsx --test tests/rapier-angular.test.ts` to check a free hinge, motor startup, a torque couple, transient contacts, moving supports and the packaged game runtime.

### Native impact checks

Enable profiling on a native simulation to check rigid contact response, including subdivisions between sampled frames. In a fresh workspace run

```sh
npm run -s open -- examples/physics.json >/dev/null
npm run -s x simulate '{"backend":"native","steps":120,"stride":30,"profile":true}'
```

Read `profile.diagnostics.impacts`. The SDK equivalent for manual stepping is `openPhysics(frame, { auditImpacts: true })` followed by `world.diagnostics()?.impacts`. Ordinary simulation avoids the audit. Profile timings include its cost.

- `checked` counts rigid contact pairs across integration subdivisions, including resting contacts. `multiPoint` counts pairs with several contact points. `coupled` counts pairs sharing a dynamic participant with another pair. These subsets can overlap.
- `points` counts individual point checks. Each accumulated normal impulse must be nonnegative and the tangent impulse must stay inside the Coulomb friction cone. For a positive friction budget B, the audit checks `frictionWork`, the excess B‖s‖ + j·s for tangential impulse j and final relative slip s. A sliding contact should spend its budget opposite the slip. A sticking contact can use less. The final normal speed must reach the thresholded restitution target. A point bearing at most 10⁻¹¹ kg·mm/s of normal impulse may separate faster.
- `bodyChecks` counts dynamic body balances. The audit compares measured changes in linear and angular momentum with the sum of impulses and moments from all contact points on each body.
- Connected dynamic bodies form a group. A shared floor does not connect them. `momentumChecks` counts groups without external supports. `energyChecks` counts groups tested for kinetic energy gain. `drivenGroups` counts groups excluded from that energy check because a moving support can do work. They still receive point and body checks.
- `violations` counts failed quantities. `failures` breaks them down by metric. `firstViolation` records the first metric, body pair, one-based tick, authored substep, adaptive subdivision, error and tolerance. Point failures identify a zero-based point. Body failures name the body. For a group failure the pair identifies a member of the group. Replay the tick with `observe` on the dynamic participants. Units are kg·mm/s for linear impulses and momentum, kg·mm²/s for angular impulse, kg·mm²/s² for energy gain and mm/s for normal speed. Tolerance is 10⁻⁹ times a per-metric magnitude scale with a floor of one on the scale. Nonfinite readings fail and use null for unrepresentable numbers.

The marble example above checked 114 pairs, including two coupled pairs. The same command on `examples/rolling.json` checked 840 multi-point pairs with 3,120 points. Both had zero violations. The audit observes the main rigid velocity solve. Cloth, fiber, pre-drift push transfer, positional correction and missed collisions fall outside it. The [verification guide](../verification/README.md) distinguishes the equation proofs from these floating-point observations.

The native solver takes a common step in the two tangent directions before projecting the accumulated impulse onto the friction disk. The step is twice the reciprocal trace of the tangential velocity response. Separate directional steps can rotate the projected impulse away from the opposing slip direction on bodies with unequal principal moments. The [verification guide](../verification/README.md#friction-and-spin) describes the proof and numerical cases. This change affects replay hashes. Compared with 3bf861f, the largest change in an observed velocity component in the rolling and marble examples over 120 ticks was below 3 × 10⁻¹³ mm/s on the development Mac.

The main native velocity solve starts with up to 256 passes when dynamic nonspheres are present and 32 otherwise. It exits early when impulse changes fall below 10⁻¹¹. Increasing the limit removed the observed speed residuals and can change trajectories. [Paired friction updates and box separation checks](PHYSICS-BENCHMARK.md#contact-solver-replay-and-timing) reduced the cost while preserving the measured replays. The iteration cap does not guarantee convergence in arbitrary stacks.

### Check locked joint axes

A contact audit can pass even when two connected bodies move apart. In native scenes with joints, `simulate` with `profile: true` includes a top-level `jointResiduals` summary. The SDK equivalent is `openPhysics(frame, { jointResiduals: true })` followed by `world.jointResiduals?.summary()`. Each enabled joint contributes one check per completed velocity solve, including internal subdivisions. The two speed peaks are Euclidean norms of the relative anchor velocity and relative angular velocity projected onto locked axes. For limited sliders and hinges the norm also includes the excess axial speed beyond the permitted travel in this interval. Each peak keeps its earliest occurrence.

Use a fresh workspace for this diagnostic. The left support starts moving at tick 3 while the right support stays fixed. Both impose a different velocity on the center body. This deliberately incompatible scene tests the breakpoint even when the sampling stride exceeds the time to failure.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
node --import tsx --input-type=module -e "import {conflictingMounts} from './examples/joint-stress.ts'; console.log(JSON.stringify(conflictingMounts()))" > "$AGENTIC3D_HOME/joint.json"
npm run -s open -- "$AGENTIC3D_HOME/joint.json" >/dev/null
npm run -s x simulate '{"steps":12,"stride":12,"stop":{"kind":"jointResidual","metric":"linearMmS","atLeast":0.01}}'
npm run -s x trace_game '{"inputs":[{"x":0,"y":0,"ticks":12}],"stride":12,"stop":{"kind":"jointResidual","metric":"linearMmS","atLeast":0.01}}'
```

Both commands report `first` on tick 3 at fraction 0.5 with 12 mm/s of unwanted speed. Sampling and capture finish the tick. Set `joint` in the stop to restrict both the breakpoint and summary to one joint. Use `angularRadS` for angular speed. A null breakpoint means no observed residual reached the requested threshold. Check `checked` for coverage. Free motion and motor tracking require separate checks.

For position drift, use `linearMm` or `angularRad`. These metrics are measured at the same solver subdivisions as the velocity checks, including between output samples.

| Metric | Error included | Motion excluded |
| --- | --- | --- |
| `linearMm` | Anchor separation along locked directions and any slider travel beyond a stop | Legal travel along a slider |
| `angularRad` | Shortest relative rotation for fixed joints and sliders, or hinge axis misalignment combined with any angle beyond a stop | Free ball rotation and permitted hinge twist |

Independent error components combine by root sum of squares. For hinges with a stop, this is a diagnostic norm of swing and excess twist. The angle calculation uses quaternion half-angle ratios to retain small errors. The summary retains the earliest peak per metric. A breakpoint records the first crossing even if the error changes again before capture.

Run these checks on the incompatible scene above.

```sh
npm run -s x simulate '{"steps":12,"stride":12,"profile":true,"stop":{"kind":"jointResidual","metric":"linearMm","atLeast":0.02}}'
npm run -s x trace_game '{"inputs":[{"x":0,"y":0,"ticks":12}],"stride":12,"stop":{"kind":"solver","metric":"jointProjectionLimitHits","atLeast":1}}'
```

The first gap is 0.05 mm at tick 3, substep 1. The summary peaks at 0.1 mm on substep 2. Both substeps exhausted the 24 position passes. This is an incompatible pair of supports. Increasing the pass count cannot make their prescribed positions coincide.

The [stress fixture](../examples/joint-stress.ts) connects two 1 kg bodies through a 0.001 kg link. With fixed mounts a one-tick 1 N pulse at 120 Hz should give all three bodies 1000 / (120 × 2.001) mm/s. Sparse refinement solves the locked rows together after scalar passes. Passive sliders and hinges contribute opposing one-sided rows. An unloaded stop can release and a loaded stop can transfer impulse through the chain. Implicit motor rows include damping, the position spring where applicable and a signed impulse bound equal to effort times interval length. See the [drive and stop checks](../verification/README.md#linked-slider-travel). Contact constraints that share moving bodies with joints participate in the [coupled correction](#impacts-on-linked-bodies). The separate position correction uses temporary displacements. For an example with a redundant constraint, import `jointStress` in place of `conflictingMounts` and call `jointStress('redundant')`. Both should finish with a null breakpoint.

A redundant hard lock can repeat an existing restriction on motion. If its remaining column in the sparse factorization is numerically zero, the solver keeps the current impulse on that row and solves the other rows. It checks the candidate against **every** original equation before applying it. Inconsistent targets fail this check. The iterative fallback remains available. Individual loads on redundant mounts can depend on solve order even when motion agrees. Avoid inferring a unique load distribution from a rigid model.

For exponential and sustained drives, the solver uses the uncapped duration to linearize the motor response. It checks each candidate against the full capped motion and travel limits. Each retry starts from the original iterative velocities. If no candidate passes in 12 attempts, the iterative result remains in place. Reaction evidence uses the final endpoint velocities to reconstruct the proposed free motion. A joint residual reports unwanted speed only. Use Lean replay to check the recorded drive and stop impulses.

The [tests](../tests/joint-residual.test.ts) check rigid spacing under sideways load, motion in both joint orders and optional Lean verification of recorded reactions. These checks cover the selected solves only.

### Impacts on linked bodies

An impact can couple two mechanisms through a single contact. Native groups contacts and joints by shared moving bodies. After 16 scalar passes, it checks for unresolved lock speeds, stop and drive errors, normal speeds and friction impulses. Frictionless joint components try the sparse solver first. If that fails, the projected solver can handle the same equations, including a mechanism with no contacts. Components with friction go directly to the projected solver with joint equations and signed motor limits included. If an integrated drive requires another trial, the solver restores velocities, spins and accumulated contact impulses before retrying.

When a light body sits between heavy neighbors, large opposing impulses can cancel. During the Newton iteration the solver updates predicted speeds from each accepted impulse increment. It tries the original equations first. If elimination fails, it can retry with a small diagonal adjustment on hard bilateral joint rows to handle redundant locks. Acceptance still uses the original equations. After applying impulses, the solver measures speeds on the bodies and tries up to two further corrections. The [impact sweep](../verification/README.md#linked-body-impacts) checks the resulting body motion.

The mixed friction solve orders contacts and joint rows together by breadth-first traversal through moving bodies. A contact occupies three consecutive axes and each scalar joint equation occupies one. The solver stores a band wide enough to include every pair of axes sharing a moving body. For `n` axes and maximum index separation `b`, the initial work estimate is `n × (b + 1)²`.

Above `max(72³, n × 32²)` the solver moves the busiest moving body into a [reduced system](../verification/README.md#linked-body-impacts) and recomputes the band. It can repeat this for several bodies. A body constrained by two of these shared bodies can also join the reduced system to avoid a singular local solve. Constraints whose moving endpoints are all shared go directly into the reduced system.

Let `w` be six times the number of shared bodies, `d` the number of direct scalar equations and `b` the remaining local half-bandwidth. The revised estimate is `n × ((b + 1)² + w × (2(b + 1) + min(w,12))) + (w + d)³`. Each scalar equation has at most two endpoints, so the reduction skips all but at most twelve impulse response components per row. The work budget stays the same. The grouping is heuristic. A wide local band, too many direct equations or a singular system can still cause scalar fallback.

For a difficult scene check `profile.diagnostics.frictionBudgetHits`, `velocityLimitHits` and `jointResiduals`. The contact and joint checks cover different constraints. A small joint residual alone cannot establish the correct rebound speed.

To reproduce the [impact test](../tests/joint-impact.test.ts) in a fresh workspace, run the following commands.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
node --import tsx --input-type=module -e "import {jointImpact} from './examples/joint-stress.ts'; console.log(JSON.stringify(jointImpact({friction:0.5,sideSpeed:30})))" > "$AGENTIC3D_HOME/impact.json"
npm run -s open -- "$AGENTIC3D_HOME/impact.json" >/dev/null
npm run -s x simulate '{"steps":1,"stride":1,"observe":["ball","left","middle","right"],"profile":true}'
```

The 1 kg sphere approaches at −120 mm/s along X and 30 mm/s along Y. After impact its X and Y speeds are about 40.027 and 23.750 mm/s, with spin about Z of 15.626 rad/s. See the [reference calculation](../verification/README.md#linked-body-impacts).

### Stop on a failed contact check

Use `stop: {"kind":"violation"}` in `simulate` or `trace_game`. This enables the native rigid contact audit independently of profiling. Rapier rejects this stop. A match returns the first failed metric as `breakpoint` and samples the completed tick, even between stride boundaries. The breakpoint locates the failing substep and subdivision. A capture contains the tick-end pose. The top-level `impactAudit` includes all checks through that tick. When `breakpoint` is null, inspect `impactAudit.checked` to confirm that contacts took place.

Run the [stress example](../examples/contact-stress.json) in a fresh workspace. A light sphere sits between two spheres each 1,000 times its mass. This is a numerical stress test with deliberately extreme inputs.

```sh
npm run -s open -- examples/contact-stress.json >/dev/null
npm run -s x simulate '{"steps":12,"stride":12,"stop":{"kind":"violation"},"profile":true,"capture":true}'
npm run -s x trace_game '{"inputs":[{"x":0,"y":0,"ticks":12}],"stride":12,"stop":{"kind":"violation"},"capture":true}'
```

Both commands should finish at tick 12 with a null breakpoint and zero failed checks. The simulation profile reports one accepted contact block and no velocity limit hits. Before the block solve, this example had a normal speed error of about 2.13 mm/s at tick 3.

For a failure case use [incompatible supports](../examples/incompatible-supports.ts). The two driven bodies demand opposite separating velocities from one sphere. In a fresh workspace, run

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
node --import tsx --input-type=module -e "import {incompatibleSupports} from './examples/incompatible-supports.ts';console.log(JSON.stringify(incompatibleSupports))" > "$AGENTIC3D_HOME/incompatible.json"
npm run -s open -- "$AGENTIC3D_HOME/incompatible.json" >/dev/null
npm run -s x simulate '{"steps":12,"stride":12,"stop":{"kind":"violation"},"profile":true,"capture":true}'
npm run -s x trace_game '{"inputs":[{"x":0,"y":0,"ticks":12}],"stride":12,"stop":{"kind":"violation"},"capture":true}'
```

Both commands should flag normal speed at tick 3, substep 2, subdivision 1 and return a capture of tick 3. The error magnitude depends on the solver. No velocity can satisfy both constraints at once.

### Stop on a solver counter

To locate a solver limit, give `simulate` or `trace_game` a `solver` stop. The threshold is a positive integer. Both commands check the cumulative counter or running peak after each authored substep, even between saved frames. They finish the tick containing the first match. The returned `solverCounter` includes the metric and its final tick-end value even when `breakpoint` is null. This works without profiling. Rapier rejects these stops.

With the incompatible supports scene above still open, run

```sh
npm run -s x simulate '{"steps":12,"stride":12,"stop":{"kind":"solver","metric":"velocityLimitHits","atLeast":2},"profile":true,"capture":true}'
npm run -s x trace_game '{"inputs":[{"x":0,"y":0,"ticks":12}],"stride":12,"stop":{"kind":"solver","metric":"velocityLimitHits","atLeast":2},"capture":true}'
```

In this example both commands report tick 4, substep 1. The counter rises from `previous: 1` to `value: 5` because the solver can exhaust several passes during one authored substep. The capture shows the end of tick 4, when the profile reports 9 hits. The breakpoint does not identify a particular pair or internal subdivision. To assess physical accuracy, inspect the contact audit or joint residuals separately.

| Question | Metrics |
| --- | --- |
| Did the solver exhaust velocity passes or decline a friction matrix? | `velocityLimitHits`, `frictionBudgetHits` |
| How much velocity work has accumulated? | `velocityPasses`, `normalBlocks`, `frictionBlocks` |
| How many joint position passes ran, and how often did they leave unresolved constraints at the cap? | `jointProjectionPasses`, `jointProjectionLimitHits` |
| How many connected joint groups received a simultaneous correction during drift or later pose repair? | `jointDriftBlocks`, `jointPoseBlocks` |
| How often did a simultaneous projection fail or exceed the rotation correction bound? | `jointProjectionFallbacks` |
| How large was the largest matrix? | `peakFactorEntries`, `peakFrictionEntries` |
| How many collision checks ran? | `pairChecks`, `narrowPhaseTests` |
| How many collision splits occurred? | `sphereSplits`, `boxSplits`, `cylinderSplits` |
| How often did motor refinement add steps or relax its limit? | `motorExtraSteps`, `motorRelaxedIntervals` require `motorStepLimit` |

Projection passes count sweeps over the joint set, including corrections after contacts. A limit hit counts one projection call with residual error above the solver tolerance after its final pass. A fallback counts a declined simultaneous correction even if later sequential passes converge. Peak matrix counters include joint preparation and displacement solves. For the actual geometric error and affected joint use [joint residuals](#check-locked-joint-axes).

In the SDK, pass the same object as `solverStop` to `openPhysics(frame, { solverStop })`. Read `world.solverHit()` after each `world.step()`. Live worlds continue until the caller stops stepping. The first hit remains available as a snapshot.

### Export point checks to Lean

Use `simulate` with `"certificate":{"tick":3,"check":true}` to check the recorded native contact points at tick 3. The optional pair, substep, subdivision and point filters narrow the selection. The command returns the observation JSON and independent Lean assertions. Check `certificate.status` and use `failedSample` to locate a rejected point. See [scene verification](../verification/README.md#check-contacts-from-your-scene) for the offline workflow, equations and limitations.

For a [moving fiber and sphere](../verification/README.md#verify-a-moving-fiber-against-a-sphere), use `"certificate":{"tick":1,"substep":1,"fiber":{"entity":"brush","body":"shoe","link":0},"check":true}`. Both backends export one tapered link's predicted sweep. The same request also covers [boxes and cylinders](../verification/README.md#verify-a-moving-fiber-against-a-box-or-cylinder) that hold a constant orientation throughout the selected substep. A verified miss covers the whole selected substep. For a verified hit, `entry.lower` and `entry.upper` bracket the first penetration beyond tolerance in substep time. A result of `inconclusive` leaves the interval unresolved.

For a selected approaching fiber impact, add `"laws":["normalClosure","coulomb","passivity"]` to the certificate. Set `velocityToleranceMmS` to control the normal closure and sticking thresholds. [Reproduce the measured example and inspect the equations](../verification/README.md#declare-impact-laws).

Use [custom impact formulas](../verification/README.md#write-an-impact-formula) on either backend to set your own acceptance criteria. For example, `"formulas":[{"name":"closure","expression":"abs(after.n) <= 0.01 * mm_s"}]` bounds residual normal speed. Supply the same fiber selection and set `check` to true to verify immediately.

Omit `fiber` to [check every selected native rigid point](../verification/README.md#check-rigid-impacts-with-formulas). For example, `"formulas":[{"name":"load","expression":"impulse.n < 121 * kg * mm_s"}]` limits normal impulse per contact. For both rigid and fiber formulas, [formulaViolations](../verification/README.md#diagnose-a-failed-formula) reports failure counts, worst samples and exact signed differences even when Lean is disabled.

Use [review_impact](../verification/README.md#review-saved-impact-evidence) with a saved certificate’s `packetId` and `sha256` to verify additional comparisons without simulating again.

For [first entry between samples](../verification/README.md#first-entry-for-a-scene-collision), open [Glancing impact](../examples/glancing.json) and run `simulate` with `{"steps":1,"certificate":{"tick":1,"sweeps":true,"check":true}}`. The certificate checks a narrow time bracket and the contact normal for each selected sphere pair that triggered a split. Inspect `sweepChecks` and `status`. A request with no matching split fails. This option also works with balances.

Add `"geometry":true` to a native rigid contact certificate to [verify the recorded geometry](../verification/README.md#verify-contact-geometry) before position correction. A successful check covers the selected contacts only.

For [momentum reconstruction](../verification/README.md#reconstruct-contact-momentum), use `"certificate":{"tick":3,"balances":"inertia","check":true}` on native rigid contacts. This checks mass, dimensions, orientation and motion against the recorded linear and angular momentum on both sides of the impulse. It includes the body and group checks below.

For [body and group balances](../verification/README.md#body-and-group-balances), set `"certificate":{"tick":3,"balances":true,"check":true}`. This also checks relative point velocity, linear and angular impulse balances, and group kinetic energy including moving support work. Omit the pair and point filters so all reactions for the selected subdivisions are included. On failure inspect `failedCheck`, `failedSample` and, for body checks, `failedEndpoint`.

### Coupled normal impulses

When the initial velocity passes do not converge, the native solver groups contact rows by shared dynamic bodies. A fixed floor connecting separate stacks does not join the groups. The [block solver](../src/physics/normal-block.ts) considers groups with at least two rows that were still changing on the last main pass. For each frictional point it checks the response of its own and neighboring normal speeds to impulses along both tangent axes. Any nonzero response, including rotation through a lever arm, excludes the group from this direct solve. Independent tangent motion permits a direct normal solve even with friction. It uses sparse Cholesky factorization to solve for the change in normal impulses. An active row carries a nonnegative load and must reach the target normal speed. An inactive row carries no load and may separate faster. The solver tries up to eight active sets, then makes up to two corrections using measured velocities for an accepted block. It declines singular systems, invalid candidate loads and unconverged active sets. After a direct solve with friction the solver projects the impulses again against the revised friction limits. It uses ordinary relaxation with a minimum of one pass. A settled group sharing only a fixed support receives no further updates.

If a frictionless group needs more work, projected successive over-relaxation at 1.7 allows up to 512 additional passes and 12,288 row updates. This iterative phase also handles singular frictionless groups and frictionless groups that exceed the sparse work budgets. Both relaxation paths divide the 12,288 row budget by the total constraint count and cap each group at 512 passes. The fallback cannot guarantee convergence in every scene.

The solver assembles responses for pairs sharing a dynamic body. It eliminates rows in reverse breadth-first order and reuses the factor for residual corrections. For N rows, assembly allows max(4096, 64N) pair visits including diagonals. Each factor allows that many entries including fill, and the sum of squared off-diagonal column lengths cannot exceed max(65536, 256N). These limits bound work for dense groups while allowing [long chains](PHYSICS-BENCHMARK.md#sparse-contact-scaling).

### Coupled friction and rotation

When tangent impulses affect normal speed, the [Rust friction solver](../portable/rigid/src/friction.rs) can solve the three components together using a banded matrix. It also handles groups for which the direct normal solve declines. Each contact must project back to its own impulses on a nonnegative normal half-line and a tangent disk whose radius depends on the normal load. The solver uses a semismooth Newton iteration with row pivoting and up to 12 Newton iterations. A trial step must reduce the largest projection error in velocity units. It can halve a step six times.

The solver uses the breadth-first contact order. If the largest separation of two contact indices sharing a dynamic body is D, the scalar half-bandwidth is B = 3D + 2. The Newton Jacobian reserves B columns below the diagonal and 2B above it to accommodate pivoting. For N scalar axes, if N(B + 1)² exceeds max(72³, 1024N), the solver tries the [shared body strategy](#impacts-on-linked-bodies) before declining the group. This keeps the former 24-point dense allowance while admitting [long narrow groups](PHYSICS-BENCHMARK.md#bent-chain-scaling). At a touching point with zero initial load and relative velocity, the active derivative lets new loads propagate in either contact order.

A rejected candidate leaves the original scalar result intact. An accepted candidate can receive two further corrections from measured body velocities. These apply small increments directly so nearly cancelling impulses on light bodies can still change the speed. Up to four scalar passes check the result. Large groups, singular matrices, poor conditioning and changes of contact state can still prevent convergence. The runtime audit remains independent of this solver and keeps its existing tolerances.

Native `profile.diagnostics` includes the following solver counters. `frictionBudgetHits` counts groups declined for excessive banded work. `peakFrictionEntries` reports the peak matrix storage estimate in scalar slots for one friction solve. This includes the response matrix, Jacobian, pivot fill, shared body factors and space for the reduced system when applicable. It excludes vectors and object overhead. The two friction matrix counters also cover projected solves on frictionless joint components. `frictionBlocks` counts accepted coupled friction solves before the final scalar passes. `peakFactorEntries` is the largest completed active factor by scalar entry count, including its diagonal. It excludes failed attempts, the response matrix and storage overhead. `normalBlocks` counts accepted normal velocity group solves, including repeated corrections during joint iteration. Position corrections can contribute to `peakFactorEntries` but do not increment `normalBlocks`. `velocityPasses` counts iterative velocity passes including per-group fallback and pre-drift push solves but excludes preparatory normal-only passes and direct factorization. `velocityLimitHits` counts solves that exhausted their budget before meeting the impulse-change threshold. A limit hit alone does not trigger the violation breakpoint. The audit measures the resulting physical quantities.

## Mechanical joints and motors

The native backend prepares each moving mount in shared Rust on desktop and WebAssembly. A slider measures travel along the rotating axis of its first body. A hinge projects out translation and the two locked angular directions before calculating the response of the motor axis. This accounts for the lever arm between the pivot and the center of mass. See the [mount checks](PHYSICS-BENCHMARK.md#mount-geometry) for a parallel-axis example and a cross-build replay.

Choose `native` or `rapier` for `physics.backend`. Map a stable joint ID to two distinct body names in `physics.joints`. At least one endpoint must be dynamic. Place both parts in their assembled pose. The solver derives the second mount from that pose, including initial rotations and collider offsets. The optional `anchorA` is measured in physical mm along the first body's local axes from its collider centre. It defaults to the centre itself. Mesh scale is already applied when fitting the collider. Set `contacts:true` to allow the two linked bodies to collide. The default suppresses their mutual contact while leaving other contacts alone.

| Type | Motion relative to the starting pose | Sample fields in addition to `active` and `gapMm` |
| --- | --- | --- |
| `fixed` | Maintains relative position and orientation | `rotationErrorRad` |
| `ball` | Free rotation about the common mount | None |
| `hinge` | Rotation about `axis` in A-local space | `axisErrorRad`, `angleRad`, `speedRadS` |
| `slider` | Translation along `axis` in A-local space | `rotationErrorRad`, `travelMm`, `speedMmS` |

The axis is normalized. Angles wrap at ±π. Equivalent quaternion signs give the same reading, with +π at an exact half turn. The native solver uses this same convention. Keep the solver revision with archived runs because a change in angle rounding can affect exact replay. A slider reports lateral anchor error in `gapMm` and signed travel separately. The other joint types report full mount separation. Inspect `frames[i].joints`, `samples[i].joints` in game traces or `world.jointState()` in a live world. Readings reflect numerical solver error. A disabled endpoint makes the joint inactive.

Use a [joint crossing](SANDBOX.md#joint-crossings) as a simulation breakpoint or a game rule. For example, `"stop":{"kind":"joint","joint":"sweep","metric":"angleRad","at":0.5,"direction":"rising"}` stops at the first positive crossing of half a radian.

The following two joints come from [Dial Catch](../examples/dial-catch.json).

```json
{
  "sweep": {
    "type": "hinge", "a": "hub", "b": "hand", "axis": [0, 0, 1],
    "motor": { "velocity": 1.1, "damping": 120, "maxEffort": 500000 }
  },
  "slide": {
    "type": "slider", "a": "hand", "b": "rider", "axis": [1, 0, 0],
    "limits": [0, 20],
    "motor": { "position": 0, "stiffness": 225, "damping": 30, "maxEffort": 5000 }
  }
}
```

Hinges and sliders accept optional ascending limits containing zero. Hinge limits and position targets stay within ±π radians. Slider limits and positions use mm. Supply either a velocity target in rad/s or mm/s, or a position target with stiffness. Both modes require positive damping and a positive effort cap. Torque uses kg·mm²/s² and force uses kg·mm/s². Motor-driven bodies stay awake for slow moves. The controller can overshoot a position during settling and carry an offset under load.

Change a running target with `world.setMotorTarget('slide', 20)` or a [sandbox motor action](SANDBOX.md#motor-actions). The original motor mode, gains and effort cap remain fixed. Prefabs accept local joint IDs, with both endpoints referring to bodies inside the prefab. An instance named `east` exposes `slide` as `east_slide`. The expanded world accepts up to 512 joints.

The [native solver](../src/physics/native-joints.ts) projects the locked directions using inverse mass and world inertia. It splits the external load around motion, corrects curved motion using the starting constraint directions and solves motor and contact impulses together. Iterations share one effort cap per integration step. When a motor reaches a travel limit, its effort uses the speed allowed by the stop. The solver applies the net impulse to the bodies and records motor and stop contributions separately. When projecting away the locked directions reduces the response norm by more than a factor of ten, native repeats the projection to recover precision on long lever arms. The [effective inertia check](../verification/README.md#effective-joint-inertia) derives the expected response from kinetic energy. The [control verifier](../verification/README.md#motor-commands-and-travel-stops) checks both contributions against final body motion. Watch the reported gaps and axis errors on closed loops, conflicting stops and large mass ratios. Smaller steps can improve convergence. Continuous collision prediction uses free trajectories and can miss a curved path. See the [pendulum comparison](PHYSICS-COVERAGE.md#reproduce-the-hinge-check).

When multiple joints share a mobile body, projecting a later joint can disturb an earlier one. Native carries the starting constraint directions through up to 16 passes to account for the resulting velocity changes. This applies to connected groups with initial locked errors below 10⁻⁶ and estimated rotation below 0.25 rad per body per substep. Other groups use the initial directions only on the first pass for aligned joints. A configured travel limit leaves this calculation unchanged until a joint needs a stop correction. That correction ends the extra velocity passes for the group for the rest of the substep. The next substep checks eligibility again so the assembly can reverse. After four passes, groups with remaining locked errors and no violated stops can solve those errors simultaneously using the original joint directions and inverse inertia. A successful correction changes velocity by the displacement divided by the substep duration. Failed solves and oversized rotation corrections fall back to sequential passes. The final pose refinement adds no velocity. See the [payload comparison](PHYSICS-BENCHMARK.md#loaded-rotor-and-inactive-limits).

Native reuses a joint’s constraint equations while both endpoints retain the same positions, orientations and inverse rotations. Each solve reads current velocities and starts with fresh motor and stop impulse totals. Audited velocity solves and motor work observations build fresh equations to record their own initial state. Joints with a rotation restriction also rebuild because the solver checks spin compatibility. See the [joint benchmark](PHYSICS-BENCHMARK.md#joint-equation-reuse).

When both endpoints restrict rotation, the native solver builds angular equations only for independent directions. For example, a fixed support and a body restricted to Z can use a hinge around Z. An X hinge on the same pair would require motion the body cannot perform. The solver reports a blocked hinge for incompatible axes. A moving support or a changing mount can also conflict with a world rotation constraint during playback. Choose a compatible mount or remove the additional world constraint. Ball joints leave relative rotation free.

For a [replayable joint certificate](../verification/README.md#replay-joint-controls-from-a-game), pass `"jointCertificate":{"tick":10,"throughTick":11,"check":true}` to `simulate` or `trace_game`. The packet includes every native velocity solve in that range, independent of pose stride. Pass its `packetId`, `sha256` and optional `leanSha256` to `verify_joints` to repeat the run and check the equations without changing the project.

Add `"poseLimits":{"maxLinearMm":0.02,"maxAngularRad":0.001}` inside `jointCertificate` to check separation, constrained rotation and travel beyond stops at each recorded solve. These [pose checks](../verification/README.md#joint-pose-limits) measure slider and hinge stop violations from the recorded mounts. The angular checks use a half-angle tangent proxy. Both digests bind the requested limits. All new recordings check [interval coverage](../verification/README.md#joint-interval-coverage) across motor refinements and collision splits. Use `failedSubdivision` to locate a failing solve inside a substep.

Add `"motionLimits":{"maxLinearMmS":1000,"maxAngularRadS":100}` to request [body motion checks](../verification/README.md#joint-body-motion-limits). These compare each joint body's center and orientation between solves. For windows starting after tick 1, the recorder saves the active endpoint poses before the first selected integration step. This lets you check even a single solve during later review. You can combine them with `poseLimits` to catch whole-assembly jumps even when the joints remain aligned.

New joint recordings also capture dynamic bodies’ [free drift](../verification/README.md#joint-free-drift) for each solver interval. With `motionLimits`, Lean checks speed during constant-acceleration travel and the rotation rate applied before position correction. Inspect `driftChecks` for coverage and `failedBody` on rejection. Earlier recordings retain endpoint-only motion checks.

To bound the net difference between free drift and the solved pose, add `"correction":{"maxLinearMm":0.01,"maxAngularRad":0.001}` inside `motionLimits`. Inspect `peakCorrectionMm` and `peakCorrectionRad` to locate the largest differences. See [joint correction limits](../verification/README.md#joint-correction-limits) for the proof scope and a runnable example.

To compare tolerances on identical samples, call [`review_joints`](../verification/README.md#review-saved-joint-observations) with the saved `packetId`, `sha256` and new `poseLimits` or `motionLimits`. The command checks a separate candidate without advancing the simulation or editing project history. Use the returned `certificate` for subsequent replay.

The [energy monitor](#mechanical-energy) tracks native motor work. Rapier motor work is unavailable through the adapter. Use [joint impulse balances](../verification/README.md#joint-impulse-balances) to check the final native velocity solve against observed body motion. The separate contact certificates still exclude joints. The [tests](../tests/joints.test.ts) check motion, momentum transfer, limits, effort caps, rotated prefab placement, replay and offline input.

### Resolve fast native motors

Set `physics.motorStepLimit` on a native scene with a motorized hinge or slider. Omit it to preserve the existing integration schedule. Try 0.1, then halve it and compare position, speed, [crossing windows](#compare-crossing-times) and cost. The allowed range is greater than zero through one. This dimensionless setting limits the step relative to motor response time. It gives no absolute guarantee on position error.

For each configured substep the solver finds the highest rate among motors with both endpoints enabled. A velocity motor uses damping. A position motor uses the larger of damping and the square root of stiffness. For substep duration H the solver uses at least `ceil(H × rate / motorStepLimit)` subdivisions. CCD can require more. All bodies advance together so contact and stop constraints share the motor's effort budget. By default motors at rest still incur the cost. The native cap remains 512 subdivisions per configured substep. If exceeded, increase the limit or configured substeps, or reduce dt.

The extra solves leave game inputs, scheduled forces and configured spring and strand sampling on their original clocks. They can change trajectories throughout the world. Solver-sampled watches see the added intervals. Joint certificates include all solves, so shorten the capture range if needed. In `simulate` with `profile:true`, `profile.diagnostics.substeps` counts all native integration intervals. `motorExtraSteps` counts intervals added above the initial CCD subdivision count at each step. It excludes later contact splits. This counter cannot predict the cost of a separate run with different motion.

Run a 30 Hz velocity motor check in a private workspace.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  node -e 'const s=require("./examples/return-trip.json"); Object.assign(s.physics,{dt:1/30,substeps:1,motorStepLimit:0.1});console.log(JSON.stringify(s))' > "$AGENTIC3D_HOME/motor.json"
  npm run -s open -- "$AGENTIC3D_HOME/motor.json" >/dev/null
  npm run -s x simulate '{"steps":7,"profile":true}'
  npm run -s x refine_physics '{"steps":10,"jointWatches":[{"joint":"shuttle","metric":"travelMm","at":6,"direction":"rising","sampling":"solver"}]}'
)
```

The unloaded slider starts from rest and follows the reference equation dv/dt = 60(32 − v). Its reference travel in mm is 32(t − (1 − exp(−60t))/60) with t in seconds. The [regression test](../tests/motor-resolution.test.ts) compares all seven tick endpoints. The motor impulse changes speed at the end of each integration interval, so longer intervals delay travel.

| Motor step limit | Peak travel error (mm) | Integration intervals |
| --- | ---: | ---: |
| Omitted | 0.88880 | 13 |
| 0.2 | 0.10667 | 70 |
| 0.1 | 0.05333 | 140 |
| 0.05 | 0.02667 | 280 |

At 0.1 the four resolutions have overlapping 6 mm crossing windows, with a maximum possible spread of 2.5 ms. The analytical crossing is about 204.17 ms. The one-substep run brackets it late, at 205.00–206.67 ms. Shared internal subdivisions can make coarse and fine runs agree while both retain integration error.

### Reduce work near the motor target

For a native scene with `physics.motorStepLimit`, set `settleSpeed` on individual motors that can tolerate coarser motion near the target. Use mm/s for sliders and rad/s for hinges. For the slider example above, add this line before printing the scene.

```js
s.physics.joints.shuttle.motor.settleSpeed = 0.01
```

At the start of every configured substep, the solver checks each enabled motor. Velocity motors compare the absolute speed error with the tolerance. Position motors compare the square root of speed squared plus stiffness times position error squared. This keeps full resolution at turning points far from the target. If the residual is within tolerance, the motor can drop its request for extra subdivisions. The motor still applies impulses, and CCD and other motors still determine the minimum number of intervals. The 512 subdivision budget applies even if the motor starts settled.

With `predictTravel`, a velocity motor compares speed against the equilibrium under the current load. For projected axial acceleration a, target u and damping d, that speed is `u + a/d`. For nonzero a, the motor must be able to deliver more than `|a| + d × settleSpeed` in axial acceleration. This reserves enough effort across the tolerance band. The solver reevaluates the load at each configured boundary. Other motors retain full sampling under direct acceleration or torque on either dynamic endpoint.

The solver retains full motor sampling for animated supports and hinges with projected travel above 0.75 radians. It also keeps full sampling when either stop lies within the current speed magnitude plus tolerance multiplied by the substep duration. A command or impulse that moves the residual outside tolerance restores refinement at the next configured boundary.

`profile.diagnostics.motorRelaxedIntervals` counts configured substeps where settling actually reduced the requested number of intervals. Check it alongside `substeps` and [compare against the fixed schedule](PHYSICS-BENCHMARK.md#motor-response). Contacts or loads transmitted by other joints can arrive during a relaxed interval. Changes to the shared solver clock can affect other bodies and solver-sampled game rules. Leave the tolerance unset when those changes matter.

### Predict velocity motor travel

For native velocity motors, set `predictTravel: true` on a hinge or slider motor to estimate motion during the interval before the final impulse solve. The default remains off for existing projects. Position motors and the Rapier adapter do not support this option. To reproduce the [benchmark](PHYSICS-BENCHMARK.md#predicted-travel), use the 30 Hz slider script above with this additional line before printing the scene.

```js
Object.assign(s.physics.joints.shuttle.motor, { settleSpeed: 0.01, predictTravel: true })
```

For starting speed v, velocity target u, damping d and duration h, let L be the axial speed change from external forces and torques over h. The predictor projects these loads through the joint's locked directions. Its unconstrained drive increment is `h d (u − v − L) / (1 + h d)`. Free motion already includes half of L in the average speed. The predictor adds the drive increment plus the remaining half of L to approximate drift at the implicit endpoint velocity. Under sustained maximum effort the mean motor increment is half the full kick, so a saturated drive uses that signed half kick. The unsaturated estimate is also bounded by this magnitude.

A velocity drive balanced by an external load should hold its position. For a predicted motor the solver defers the axial stop during preparation so the stop cannot react to the load in isolation. Prediction, position correction and the final coupled solve still enforce travel limits. The [loaded slider benchmark](PHYSICS-BENCHMARK.md#opposing-load) shows how to check motion against a reference.

The solver distributes the estimate across both endpoints through the joint's projected response. It restores the physical linear and angular momentum before position correction and the contact and motor impulse solve. The actual solve still owns the full effort budget. CCD subdivision considers both starting and predicted motion. This also covers a motor starting at zero speed. [Regression tests](../tests/motor-resolution.test.ts) exercise a capped hinge, an unloaded slider, and a slider held against a 0.1 mm obstacle with both CCD modes.

Each predictor uses the current state in joint order. Contact reactions, load changes, rotating supports and other joint constraints may change the velocity achieved. A collision split shortens the interval and the solver recalculates the estimate. This method is approximate, and it can change contact and game timing. Check timestep sensitivity on the actual scene. Lean checks the recorded final velocity solves. It does not prove the continuous trajectory or the predictor's accuracy.

### Integrate velocity drives under constant load

Set `predictTravel` to `"exponential"` on a native slider or hinge velocity motor to integrate both speed and travel. This changes the impulse law as well as the predicted pose. For example, use this motor in Return Trip without setting a motor step limit.

```json
{ "velocity": 32, "damping": 60, "maxEffort": 8000, "predictTravel": "exponential" }
```

Over each solver interval the [integrator](../src/physics/velocity-drive.ts) holds the projected external acceleration a and inverse effective mass fixed. It solves `v′ = a + clamp(d × (u − v), −C, C)`, where C is maximum effort times inverse effective mass. On a free segment of duration h with starting acceleration A, speed changes by `A × (1 − exp(−dh)) / d`. Integrating this speed gives displacement. At an effort cap the acceleration is constant. The solver splits the calculation at transitions between these regimes, including braking under an overpowering load.

The closed form applies to this scalar equation. Changing joint geometry, simultaneous contacts and other motors can change the projected acceleration within an interval. Collision previews use the interval's mean drift. Travel stops retain the coupled limit solve, and motor work uses the existing midpoint estimate. Check convergence with smaller steps for these cases. The [version 7 Lean joint certificate](../verification/README.md#verify-exponential-joint-controls) checks the exponential proposal and final velocity solve when damping times the uncapped duration is at most 4.

See the [reference trajectories](PHYSICS-BENCHMARK.md#exponential-drive), [independent integration tests](../tests/velocity-drive.test.ts) and [Lean checks for isolated drives](../verification/README.md#exponential-motor-observations).

### Check a driven hinge against free motion

Use `freeHinge` in `simulate`, `trace_game` or `compare_game` to check a velocity motor with fixed A and dynamic B. Supply a joint name, `direction` (`rising` or `falling`) and an `at` angle in radians from −π to π. The observer checks every fixed tick even when the trace omits intermediate poses. A separate `freeSlider` can run alongside it.

Run the [Dial Catch comparison](../examples/requests/hinge-drive.json) in a temporary workspace.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/dial-catch.json >/dev/null
  npm run -s x compare_game - < examples/requests/hinge-drive.json
)
```

For a unit hinge axis **u**, fitted center inertia tensor **I**, mass *m* and center-to-pivot offset **r**, the reference uses the polar moment **u**ᵀ **I** **u** + *m* |**r** × **u**|². All vectors use B's local axes. Dividing maximum torque by this moment gives the angular acceleration cap. Between commands the reference integrates the capped velocity response from its own last prediction. It shares the fitted geometry and starting state with the simulation and uses a separate integration formula. By default it ignores all external torques. Enable scheduled loads as described below to include gravity, point forces and impulses. Contacts, articulated joints, resets, drag and stops remain excluded. Use [fixed attachments](#include-fixed-attachments) for rigid payloads.

The hand has moment 605.667 kg mm² about the hub. The unloaded model reaches 1 rad on tick 111. In the example Rapier reached it on tick 112 and native exponential on 111. The simulated hand carries a moving rider that the reference excludes. These differences include the effect of that load. Use the [isolated rotor tests](../tests/free-hinge.test.ts) for a known torque comparison. A 10 kg mm² rotor starting from rest under 100 kg mm²/s² for one second turns through 5 rad and reaches 10 rad/s.

`peakAngleRad` measures the shortest circular error, so wrapping through ±π avoids a spurious full turn of error. `peakSpeedRadS` compares signed angular velocities. The reference checks periodic marks on its unwrapped displacement each tick. The observed motion uses the game's shortest arc between tick endpoints. `firstAmbiguousTick` flags a predicted displacement of at least π in one tick. Endpoints cannot resolve complete turns or excursions that reverse inside a tick. Check `firstCrossingMismatch` and use finer timesteps or [solver sampling](SANDBOX.md#joint-crossings) when timing matters.

### Check a hinge under changing loads

Set `"loads":"scheduled"` inside `freeHinge` in `simulate`, `trace_game` or `compare_game`. The [braking example](../examples/requests/hinge-brake.json) applies a 1 N opposing force 30 mm from the shaft through tick 60 and a world impulse at the rotating point on tick 61.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/dial-catch.json >/dev/null
  npm run -s x simulate - < examples/requests/hinge-brake.json
)
```

The isolated hand reaches 0.75 rad at tick 105 in the prediction. The simulated mechanism with its rider reaches the mark at 106. An agent can inspect `firstCrossingMismatch` for this difference even at stride 120.

The reference computes the moment about the fixed pivot from the predicted point and force. A missing point means the center of mass. A local point is an offset from that center. World points are absolute. It converts newtons to kg mm/s² and projects the cross product of lever arm and force onto the shaft. Gravity acts at the center of mass. Each impulse changes angular speed before motion by its projected angular impulse divided by the polar moment. `impulseTicks` counts nonzero net changes. Rule loads start on the next motion tick.

When the point and force rotate together, their axial moment stays constant. The same holds for a fixed world point and world force. The reference uses the analytic capped drive response for constant torque. Mixed frames and off-axis gravity can produce a sine and cosine of the predicted angle. `numericalTicks` counts ticks requiring adaptive fourth-order Runge–Kutta integration. The algorithm compares a full step with two half steps and fails explicitly if the subdivision budget runs out. The [tests](../tests/free-hinge.test.ts) independently check changes in kinetic and potential energy against work.

The reference follows rotating loads continuously. The simulation samples prescribed loads at the start of each tick. This distinction can produce measurable differences at high speed. These trajectory checks are numerical evidence, separate from the Lean checks on recorded solves.

### Include fixed attachments

Set `"attachments":"fixed"` in a `freeHinge` or `freeSlider` watch to include the moving body and every dynamic body connected by fixed joints. The default still isolates B. The reference traverses either direction, counts each body once in loops, and uses the fitted mass of each compound as one body. It rejects fixed chains reaching a static or kinematic body and fails when an observed link becomes inactive.

For a slider the motor accelerates the sum of the masses. For a hinge each member contributes its own inertia about the same world pivot, including its center offset. Add `"loads":"scheduled"` to project gravity, forces and impulses on every member using that member's placement. This assumes rigid motion from the observed drive's initial speed. Independent starting velocities, resets, and other constraints can break that assumption.

Inspect `assembly.bodies`, `massKg` and `links` in the watch report. `excludedJoints` lists other joints touching the group that the reference does not model. In particular the sliding rider in Dial Catch remains a separate degree of freedom. `peakGapMm` and `peakRotationRad` identify the worst measured fixed-joint error and its tick across the run. These diagnostics do not impose a pass threshold.

#### Weighted rotor

The [rotor](../examples/weighted-rotor.json) has a 1.5 kg beam and two 1 kg weights 12 mm from the shaft. Their combined polar inertia is 114.5 + 2 × (6 + 144) = 414.5 kg mm². A capped torque of 829 kg mm²/s² accelerates it at 2 rad/s². The [recording](../examples/requests/weighted-rotor.json) taps the brake on tick 30. A local force on the rotated coral weight opposes the motor with 240 kg mm²/s² for the next 60 ticks.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/weighted-rotor.json >/dev/null
  npm run -s x compare_game - < examples/requests/weighted-rotor.json
  node -p 'JSON.stringify({replay:{inputs:require("./examples/requests/weighted-rotor.json").inputs}})' | npm run -s x package_game -
)
```

The reference and both backends crossed 1 rad on tick 130. With the rotor open, run `npm run -s x time_action '{"inputs":[{"x":0,"y":0,"ticks":180}],"from":1,"through":90,"backends":["native","rapier"]}'` to scan brake timing. Native won for presses on ticks 16–48 and Rapier on ticks 15–47. Both lost without braking.

At four substeps per tick the baseline native peak angle error was 0.00225 rad and Rapier's was 0.000285 rad. Replacing `against` with `{"predictTravel":{"spindle":"exponential"}}` reduced the native angle error to 0.00000221 rad. Native speed errors were 0.00000265 and 0.00000267 rad/s respectively.

### Check a slider against free motion

Use `freeSlider` in `simulate`, `compare_game` or `trace_game` to distinguish backend disagreement from a departure from the ideal motor response. Choose a velocity slider with fixed body A and dynamic body B. The following [Return Trip](GAME.md#return-trip) comparison leaves the saved scene unchanged.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/return-trip.json >/dev/null
  node -e 'console.log(JSON.stringify({
    ...require("./examples/replays/return-trip.json"),
    against:require("./examples/patches/return-trip-exponential.json").solver,
    freeSlider:{joint:"shuttle",at:54,direction:"rising"}
  }))' | npm run -s x compare_game -
)
```

Replace `against` with `{backend:"rapier"}` for the second backend. With the original 120 Hz clock and two substeps, the measured first rising crossing and peak absolute errors over each replay were as follows.

| Solver | 54 mm crossing tick | Peak travel error (mm) | Peak speed error (mm/s) |
| --- | ---: | ---: | ---: |
| Native default | 206 | 0.13333 | 2.67012 |
| Rapier | 205 | 0.00677 | 0.36315 |
| Native exponential | 205 | 1.36 × 10⁻¹³ or less | 7.11 × 10⁻¹⁵ or less |

The reference predicts tick 205. The default native drive applies its final speed change after moving the body, so it lags during acceleration. Exponential integration includes motion during the interval. This result is specific to the unloaded slider. Each reference follows that session's actual motor commands, including different command timings caused by game rules.

The [reference implementation](../src/physics/free-slider.ts) starts from measured travel and speed at spawn. It evaluates elapsed time since the last target change, carrying forward the predicted state at every reversal. If starting speed error is e, damping d and maximum acceleration C (maximum effort divided by body mass), the initial constant-acceleration phase lasts `max(0, |e| / C − 1 / d)` seconds. During the remaining time t, the motor closes the fraction `1 − exp(−dt)` of the remaining speed error. The displacement equals target speed times t minus the speed change divided by d.

The report measures tick endpoints before game rules, independent of trace stride. A plain `simulate` run keeps the initial command and stops collecting observations at any requested breakpoint. `expectedTick` and `actualTick` are null if the respective trajectory never crosses the mark. `peakTravelMm` and `peakSpeedMmS` include the tick, expected value, observation and absolute error. By default the reference ignores gravity, other loads, contacts, stops and resets. See [changing loads](#check-a-slider-under-changing-loads) to include commanded inputs. Those can legitimately move a slider away from free motion. Disabled joints are rejected. Comparison `matched` still describes agreement between replays, independently of the reference.

The [example patch](../examples/patches/return-trip-exponential.json) also works as `changes` for tracing or packaging. For a separate Lean check of four native solves at the first reversal, use `trace_game` with that patch, the recording and `"jointCertificate":{"tick":231,"throughTick":232,"check":true}`. The [certificate](../verification/README.md#verify-exponential-joint-controls) checks recorded joint equations for those ticks. It does not certify the free-motion calculation or the full game.

### Check a slider under changing loads

Set `"loads":"scheduled"` inside `freeSlider` in `simulate`, `trace_game` or `compare_game`. The [release example](../examples/requests/slider-release.json) uses Return Trip's 1 kg carriage. It applies −1.2 N along the rail for one second and then a positive impulse of 12 kg mm/s on tick 121.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/return-trip.json >/dev/null
  npm run -s x simulate - < examples/requests/slider-release.json
)
```

The drive targets 32 mm/s with damping 60 per second. The opposing force contributes −1200 mm/s², so the loaded terminal speed is 12 mm/s. The impulse raises speed to approximately 24 mm/s at release. After another half second the predicted travel is 27.66667 mm. The reference checks every tick even though the example saves only the first and last poses.

| Solver | First rising crossing of 6.02 mm | Peak absolute travel error (mm) |
| --- | ---: | ---: |
| Native default | 79 | 2.53125 |
| Rapier | 63 | 0.00153 |
| Native exponential | 63 | Below 1.4 × 10⁻¹³ |

To reproduce the first two rows, omit `changes` in the request and set `backend` to `native` or `rapier`. The sample includes the exponential patch. To check the native equations at release with Lean, add `"jointCertificate":{"tick":120,"throughTick":121,"check":true}`. That checks four recorded solves in this example. The reference trajectory is a separate numerical comparison.

The reference projects gravity and inputs onto the rail using the initial transforms. It sums overlapping world and local forces, includes their final scheduled tick and applies impulses before motion. A force or impulse issued by a game rule first affects the next motion sample. Local axes remain fixed in this ideal slider model. The calculation uses the commanded inputs independently of backend force reporting. It excludes drag, springs, articulated joints, controller impulses, contacts, travel stops and resets. Use [fixed attachments](#include-fixed-attachments) for rigid payloads. Off-center loads contribute their translational component only.

For constant projected acceleration a, the uncapped terminal speed is `target + a / damping`. If the required effort exceeds the limit, the reference integrates constant acceleration until the drive can regulate speed again. A load stronger than the motor can push it through both effort limits. The [tests](../tests/loaded-slider.test.ts) cover that transition in both directions.

`loadChanges` counts changes in net projected acceleration from an initial value of zero. `impulseTicks` counts nonzero net axial kicks. `final` compares the last expected and measured states. `firstCrossingMismatch` preserves both before and after positions at the first tick where the crossing decisions differ. Inspect these values for rounding close to a threshold. For example, changing the mark to exactly 6 mm produced a one-tick difference in the exponential run despite less than 10⁻¹² mm of travel error. The comparison keeps the game's strict crossing rule.

### Tune a velocity slider

Use `tune_slider` through the CLI, MCP or `studio.call`, or call `tuneSlider(scene, request)` directly. The [example](../examples/requests/tune-slider.json) tests the release above and a recorded round trip in separate worlds.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/return-trip.json >/dev/null
  npm run -s x tune_slider - < examples/requests/tune-slider.json
)
```

Trial zero uses the current solver. By default the tuner also tests native exponential integration, Rapier and native default integration at the current substep count, skipping duplicates. Supply `alternatives` to choose up to 12 solver patches instead. Each starts from the saved scene. A case contains either `steps` with optional temporary force and impulse schedules, or recorded `inputs`. The limit is eight cases and 240,000 requested ticks across all trials before deduplication.

Every case must pass both peak error bounds (`maxTravelMm` defaults to 0.001 and `maxSpeedMmS` to 0.01). The free slider reference always includes scheduled loads and has the exclusions described above. Use it for unconstrained motion between stops. By default every crossing decision must match. Set `crossing` to `required` to demand at least one crossing in each case too, or `ignore` to evaluate motion without checking crossing ticks.

Replays must retain the baseline score and status. In the example native exponential wins with four points on tick 893, one tick after the baseline. Set `maxTickShift` to zero to reject that shift. To protect intermediate actions, set `maxSignalShift` too. It requires the [same ordered events and rule decisions](SANDBOX.md#check-event-order-and-timing) within that many ticks of the baseline. Each replay trial after the baseline includes `signalComparison` when enabled. A mismatch adds `signals` to the case failures. In the example, a two-tick signal allowance rejects the exponential drive and a three-tick allowance accepts it. Omit this option to check just the final gameplay outcome and any requested finish tolerance.

`selected` is the zero-based index of the passing trial with fewest configured substeps, breaking ties in trial order. Substeps are a work heuristic. The tuner does no wall-clock benchmarking. A null index means no trial passed. For a new selection, review the returned `edit` and pass it to the `edit` command to commit against the tested revision. Tuning itself leaves history untouched. The direct SDK function returns `changes` without a revision.

### Tune one solver for several payloads

Both drive tuners accept `massesKg` on any case. Each entry sets the total mass of a top-level dynamic body in kilograms. A compound uses its root name and retains the relative densities of its shapes. Unknown bodies, fixed or kinematic bodies, and nonpositive masses are rejected. Mass changes leave the motor effort and load schedules alone.

Run the [payload study](../examples/requests/rotor-payloads.json) in an isolated project.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/weighted-rotor.json >/dev/null
  npm run -s x tune_hinge - < examples/requests/rotor-payloads.json
)
```

The native exponential setting passed all three cases at four substeps. The original motor integration exceeded the 0.00001 rad angle limit in each case.

| Mass of each weight | Polar inertia (kg mm²) | Test | Crossing tick |
| ---: | ---: | --- | ---: |
| 1 kg | 414.5 | Brake on tick 30 | 130 |
| 1.04 kg | 426.5 | Brake on tick 30 | 132 |
| 5 kg | 1614.5 | 260 simulation ticks without braking | 237 |

Each recording is compared against the current solver with **that case's masses**. Both brake recordings won, and the 1.04 kg case also checked presses on ticks 38–40. By default a matching loss can pass. This example sets `requireWin: true` on each recording so a loss or unfinished round adds a `win` failure. The existing score, status and timing checks still apply.

With `requireWin`, every valid retiming must also reach its press and win. The tuner checks the baseline even when `checkMotion` is off and charges one extra replay per valid press for this audit. `actionComparison.missedWins` lists intervals where the tested solver failed to win or finished before the press. This includes losses shared by both solvers. `lostWins` lists only wins the original solver achieved and the alternative lost. Conflicting presses remain excluded. Check `conflicts` before claiming coverage. To find a viable range first, run the [cross-payload brake search](SANDBOX.md#find-a-winning-input-across-payloads).

Returned cases include any mass overrides, slider reference mass (`massKg`) or hinge inertia (`inertiaKgMm2`). When a retimed input fails, pass the returned `actionComparison.replay` directly as a tuning case to reproduce the input, its masses and the win requirement. To recheck whether the press was reached, retain the original range request.

The proposed edit changes only the solver. To use a particular payload in other commands, pass `changes.massesKg` alongside the solver patch. For example, with Weighted Rotor open, package the heavier winning replay without changing the saved project.

```sh
node -e '
  const study = require("./examples/requests/rotor-payloads.json")
  const {inputs, massesKg} = study.cases[1]
  const changes = { massesKg, solver: study.alternatives[0] }
  console.log(JSON.stringify({changes, replay:{inputs}}))
' | npm run -s x package_game -
```

The same patch works with `simulate`, `refine_physics`, `trace_game` and `edit`. Only `edit` saves it. When a patch replaces physics, the mass overrides apply to the replacement. Revision review treats mass edits as writes to the physics configuration.

### Tune a velocity hinge

Use `tune_hinge` through the CLI, MCP or `studio.call`, or call `tuneHinge(scene, request)`. It uses the same case format, trial selection, replay checks and revision handling as [slider tuning](#tune-a-velocity-slider). Supply a `freeHinge` watch and peak error limits in radians (`maxAngleRad`, default 0.001) and radians per second (`maxSpeedRadS`, default 0.01). Scheduled loads are always included. A prediction spanning at least half a turn during one tick fails with `ambiguous`, even if crossing checks are disabled. Reduce the scene timestep to resolve the motion.

Both tuning commands accept `maxGapMm` and `maxRotationRad`. Either limit enables [fixed attachments](#include-fixed-attachments) and requires at least one fixed link. The case exposes the worst attachment errors with tick and link names and lists unmodeled joints in `excludedJoints`. Treat these as model limitations even on passing trials.

The [rotor request](../examples/requests/tune-hinge.json) checks an unbraked run and a recorded brake input against four configurations. It requires exact crossing and replay timing, including intermediate decisions.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/weighted-rotor.json >/dev/null
  npm run -s x tune_hinge - < examples/requests/tune-hinge.json
)
```

| Trial | Result on the supplied cases |
| --- | --- |
| Native, four substeps | Angle error exceeded 0.001 rad and the unbraked crossing was one tick late |
| Native exponential, four substeps | Both cases passed, with crossings on ticks 120 and 130 |
| Rapier, four substeps | Attachment gap and rotation exceeded their limits |
| Rapier, eight substeps | Both cases passed |

Before applying a proposed edit, include gameplay inputs near the edges of the winning window. In this fixture the eight-substep candidate also preserved wins on ticks 16, 31 and 47. On a brake press at tick 48 it reached the mark on tick 127 as predicted, before scoring opened on tick 128. The baseline won and the candidate lost. To reproduce the rejection, append this case to the request.

```json
{"inputs":[{"x":0,"y":0,"ticks":47},{"x":0,"y":0,"ticks":1,"action":true},{"x":0,"y":0,"ticks":132}]}
```

#### Check nearby inputs before accepting a solver

For either tuner, add an [action range](SANDBOX.md#compare-a-range-of-press-timings) to a replay case. The tuner compares every candidate against the current solver on each retimed recording. It uses the request's `maxTickShift` and `maxSignalShift` when provided. Each pair counts toward the same 240,000-tick budget. The extra comparisons check gameplay by default. Set `actionRange.checkMotion` to true to apply the mechanical limits to each retimed run as well.

With Weighted Rotor open, this example tests the eight-substep candidate on the original cases and brake presses 47–49.

```sh
node -e '
  const request = require("./examples/requests/tune-hinge.json")
  request.alternatives = [{backend:"rapier",substeps:8}]
  request.cases[1].actionRange = {from:47,through:49}
  console.log(JSON.stringify(request))
' | npm run -s x tune_hinge -
```

The candidate still wins the recorded game. Its second case reports `actionRange` in `failures` and `actionComparison.firstMismatch.start` equals 48. No edit is proposed. Reducing the upper bound to 47 removes this failing input, so the reported coverage matters when reviewing a proposal.

#### Check motion throughout an action range

A solver can preserve the win, score and event timing while exceeding a speed limit on another input. The [rotor sweep](../examples/requests/rotor-sweep.json) checks the original brake press at tick 30 plus presses on ticks 38–40.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/weighted-rotor.json >/dev/null
  npm run -s x tune_hinge - < examples/requests/rotor-sweep.json
)
```

The eight-substep Rapier candidate passed the original speed error limit of 0.0003 rad/s. Every retimed run won with matching game signals. The candidate exceeded the speed error limit for presses on ticks 39 and 40, so the command returned no edit. The largest error was 0.000321 rad/s on simulation tick 129 after the press on tick 40.

For a native comparison replace `alternatives` in the same sweep with `[{"predictTravel":{"spindle":"exponential"}}]`. At four substeps all four inputs passed. Across the three retimed runs peak speed error fell from 0.000361 to 0.00000374 rad/s after correcting the coupled projection in the native solver. This measures accuracy on this assembly. It does not measure runtime speed or establish a general backend ranking.

Both `tune_hinge` and `tune_slider` accept this option. They apply the same trajectory, crossing and fixed attachment checks to the baseline and every alternative. Each valid press adds one baseline run to the budget in addition to the paired comparisons. The tuner samples every physics tick, including ticks before the press.

- `motionSweep.samples` counts the retimed motion samples separately from the original case.
- `motionSweep.peaks` identifies the largest error for each metric, its press start, the simulation tick, and the attachment name where applicable. Ties keep the earliest start.
- `motionSweep.failedStarts` groups failing press intervals by mechanical reason. `actionComparison.different` includes both mechanical and gameplay failures.
- Set `actionRange.includeReplay` to true to retrieve `actionComparison.replay`. For a detailed check, use that recording as a single case with the same solver and limits. The first failure can precede the worst error.

### Drive a body against a sustained contact

Set `predictTravel` to `"sustained"` on a native velocity motor when a slider or hinge pushes a load already touching it. The [guided payload](../examples/guided-payload.json) starts a carriage against a sphere on a parallel guide. Run this in a temporary workspace.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/guided-payload.json >/dev/null
  npm run -s x simulate '{"steps":60,"stride":10,"jointCertificate":{"tick":1,"check":true}}'
)
```

The check requires Lean. Omit `check` to record evidence without running the verifier. Compare the [two contact modes](PHYSICS-BENCHMARK.md#guided-payload) by changing the motor to `"exponential"`.

The solver projects the accumulated normal and friction impulses at each dynamic endpoint onto the motor's free axis. Each velocity iteration treats the projected speed change divided by interval duration as an additional constant acceleration. The impulse is removed from the starting speed to avoid counting it twice. The pose predictor still runs before contacts are available. This approximation improves speed under sustained loading and can still leave travel error.

The contact must have zero rebound target. Along the current normal, the solver estimates a starting gap of at most 10⁻⁷ mm and an initial relative speed within 10⁻⁸ mm/s after removing the translational acceleration kick. Other contacts keep the exponential mode's impulse timing. Rotation, changing normals, contact corrections and compound shapes can affect this estimate. Use substep refinement to measure sensitivity. Existing projects retain their selected mode.

### Push several payloads

The [payload chain generator](../examples/payload-chain.ts) extends Guided Payload with 1–128 touching spheres on individual slider guides. An opposing 0.6 N force on the carriage acts during ticks 3–6. Generate eight payloads and inspect the solver diagnostics in an isolated workspace.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  node --import tsx --input-type=module -e 'import {payloadChain} from "./examples/payload-chain.ts"; console.log(JSON.stringify(payloadChain(8).scene))' > "$AGENTIC3D_HOME/chain.json"
  npm run -s open -- "$AGENTIC3D_HOME/chain.json" >/dev/null
  npm run -s x simulate '{"steps":9,"stride":1,"profile":true}' > "$AGENTIC3D_HOME/run.json"
  node -p 'require(process.argv[1]).profile.diagnostics' "$AGENTIC3D_HOME/run.json"
)
```

The native solver groups contacts connected through dynamic endpoints. For an active sustained motor, a group of resting contacts can transfer its normal load through a sparse solve during velocity iteration. The solver reuses the factor only while all rows are active in the same solve. Releasing a contact changes the active set. A scalar pass after each correction updates friction against the revised normal load. Mixed impacts, coupling between normal and friction directions, singular matrices and work limits can prevent group refinement. Scalar iteration remains available.

The initial position pass also records estimated contact planes. For connected sustained contacts with residual penetration above 10⁻⁷ mm, a separate mass-weighted translation solve reduces overlap using temporary displacement vectors. This leaves physical velocities untouched. Subsequent joint projection and collision passes handle remaining errors. The procedure linearizes the contact geometry. Check penetration and timestep sensitivity on curved or rotating configurations.

See the [chain benchmark](PHYSICS-BENCHMARK.md#payload-chain) for the difference between agreement across bodies and accuracy against continuous motion.

## Springs and elastic cables

The [pendulum wave](../examples/pendulum-wave.json) hangs seven colored spheres from a rotated rail. Each sphere has two elastic cables. Reduced gravity slows the swing for review. Try the [movie](../../Pendulum%20wave.mp4) or [animated GLB](../../Pendulum%20wave.glb). Reproduce from the studio directory in a fresh workspace.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/pendulum-wave.json
  npm run -s x simulate '{"steps":240,"stride":60}'
  npm run -s x simulate '{"backend":"rapier","steps":240,"stride":60}'
  npm run -s x export '{"motion":{"fps":48,"duration":5},"aspect":1.5}'
  npm run -s x render '{"time":1.35,"freeze":true,"width":1440,"height":960,"samples":64,"toneMapping":"filmic","denoise":true}'
  npm run -s x movie '{"width":864,"height":576,"fps":30,"duration":5,"samples":12,"toneMapping":"filmic","denoise":true}'
)
```

A single entry in `physics.springs` can look like this.

```json
{
  "suspension": {
    "a": "rail",
    "b": "coral",
    "anchorA": [0, 0, -60],
    "restLength": 64.2,
    "stiffness": 5000,
    "damping": 80,
    "tensionOnly": true,
    "visual": "thread0_0"
  }
}
```

- A and B must be distinct physics bodies. At least one must be dynamic. Expanded prefab names work. [Prefab springs](PREFABS.md#reusable-mechanisms) use local references within their definition. Each optional anchor is a local XYZ offset in millimetres from the collider center, rotated with the body. Off-center loads apply torque. Omitted anchors use the center.
- Rest length is in mm, stiffness in N/m and damping in kg/s. Damping defaults to zero. A spring pushes and pulls by default. A tension-only cable goes slack below rest length and never pushes. In the default `axial` mode coincident endpoints have no force direction and carry zero load.
- Set `mode` to `point` for a compliant mount. Use `restLength` zero and leave `tensionOnly` false. The solver applies stiffness and damping along three world axes, including damping transverse motion at zero separation. A single mount permits rotation around the attachment. Spread several mounts across a surface to resist rotation.
- The optional visual names a circular cylinder part without a body, parent, children or tracks. Its XY diameter is preserved. Its matrix spans the two anchors with a minimum displayed length of 0.001 mm. This connector has no collision geometry. Disabling an endpoint suspends the constraint and hides the visual in sandbox play.
- Read `springLoads` on a simulation sample or call `world.springLoads()` in the SDK. Loads are impulses divided by the last fixed timestep in millinewtons. Axial loads are signed with positive tension. Point loads report the vector magnitude. Disabled connections are absent. Tick zero has no loads.

Both adapters default to the same implicit spring and damper calculation before collision resolution. The host supplies body snapshots, external loads and sampled kinematic targets, then applies each solved impulse pair to the selected backend. The [shared Rust kernel](PHYSICS-BENCHMARK.md#spring-assembly) transforms anchors, predicts velocities, builds the Jacobians and computes spring energy, impulses and residuals on native and WebAssembly. Each substep starts with up to twelve passes in name order. When these reach the iteration limit, the solver groups the equations by shared dynamic endpoints. It solves the remaining error using the same sparse factorization as rigid contact, with a diagonal term for spring compliance. Springs can push and pull. Cables can release. For groups that exceed the sparse budgets or fail factorization, a preconditioned conjugate gradient solve evaluates the response using scratch velocities and spins. This uses linear storage, up to eight active set iterations and a total of 128 conjugate gradient iterations per group. If both corrections fail the solver retains the scalar result and increments the unresolved group counter. Dynamic endpoints receive equal and opposite impulses. Kinematic speed comes from the next anchor position. Contact resolution and spring loads interact on subsequent ticks. Large timesteps can damp fast motion. Choose a smaller timestep for stiff networks. Cables model elastic extension along a straight segment, without sag, wrapping or bending.

Set `integrator` per link to `symplectic` for resolved oscillations. This uses the initial extension for the elastic impulse and keeps damping implicit. It avoids the default method's artificial decay for a free oscillator. Use `implicit` (the default) for stiff networks. The symplectic method can become unstable. For an isolated undamped axial oscillator keep h√(k/m) well below 2, with h equal to dt divided by substeps. Coupled networks can have faster modes than any single link. Check the motion over the intended duration and increase substeps if needed. The [oscillator benchmark](PHYSICS-BENCHMARK.md#spring-refinement) includes an exact reference.

In the one-kilogram static check at 1 ms per tick, a 100 N/m spring supports 300 mN. The predicted height is 7 mm. After two seconds native measured 7.0000 mm and Rapier 6.9962 mm. Run `node --import tsx --test tests/springs.test.ts` for this check and the free oscillator, mass center, offset, moving support and visibility tests.

### Testing a friction grip

The [pick and place scene](../examples/pick-place.ts) drives two guides. Each guide carries an 80 g dynamic pad on four point mounts. Only friction holds the free 50 g block between the pads. The guides close, lift 40 mm, translate 40 mm and open. With zero friction the same motion leaves the block behind.

Run `node --import tsx benchmarks/grip/review.ts` in the studio directory for center coordinates in mm at 0.6, 1.0 and 1.4 seconds. Add `--movie` with ffmpeg installed for the two native MP4s and scene files in the parent directory. The 240 Hz regression checks both backends within 1 mm.

| Steps per second | Native hold height (mm) | Rapier hold height (mm) |
| ---: | ---: | ---: |
| 120 | 53.49 | 46.97 |
| 240 | 53.84 | 54.02 |
| 480 | 53.89 | 53.91 |

The commanded center height is 54 mm. The actual height depends on mount compliance, friction and timestep. At 240 Hz the native block previously dropped before release. Its center was around 16 mm at one second. Native now transfers start-of-tick impulses through existing inelastic dynamic face contacts before advancing positions. The solver rechecks contact geometry and filters each tick. This extra pass covers directly pushed pairs with at least three contact points. Impacts, edge contacts and rolling still use their existing integration paths. The test measures a rigid box grip. It does not establish soft tissue or fiber behavior.


## Timed and off-center impulses

Author `physics.impulses` as an array of up to 4096 entries. Steps start at 1. Each push runs once before spring forces and integration. Entries on the same step retain array order. A disabled body skips that step's push. Resetting a body leaves the schedule clock alone. Starting a new world replays the schedule.

```json
[{"step":48,"target":"tile0","vector":[50,0,0],"at":{"local":[0,0,7]}}]
```

Vectors use world axes and kg mm/s. Omit `at` for the center of mass, use `local` for a rotating offset from that center in mm, or `world` for an absolute point in mm. Game impulse actions accept the same `at`. The SDK exposes `world.impulse(name, vector, at?)` and `world.motion(name)`. Motion snapshots return enabled state, world center in mm, quaternion XYZW, velocity in mm/s and spin in rad/s. Only dynamic bodies can receive impulses or supply these snapshots.

Load [Tile Relay](../examples/tile-relay.json) in an isolated workspace. The following simulates the first row without the game controller, compares it to a no-push run and packages the complete game with a replay.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open examples/tile-relay.json
npm run -s x simulate '{"steps":120,"stride":24,"observe":["tile0"]}'
npm run -s x simulate '{"steps":120,"stride":24,"observe":["tile0"],"impulses":[]}'
node -e 'console.log(JSON.stringify({replay:require("./examples/replays/tile-relay.json")}))' | npm run -s x package_game -
```

The simulation override replaces the schedule for one call. Sampling stride affects reporting only. In the game, wait for the center indicator to turn green and press Space or Action once. The second row has to reach its final tile before tick 600.

## Sustained forces

Set `physics.forces` to an array of up to 4096 entries. This example applies 2 N along a dynamic body's local X axis for 50 ticks. The point sits 3 mm above its center of mass in body coordinates.

```json
[{"target":"ball","start":11,"end":60,"newtons":[2,0,0],"space":"local","at":{"local":[0,0,3]}}]
```

Ticks start at 1 and both endpoints are inclusive. Direction defaults to world axes. Each component is limited to ±1,000,000 N. The point is independent of direction. Omit it for the center of mass or use `at.world` for an absolute point in mm. Each tick, the engine transforms directions and points, adds overlapping forces and moments, and holds the result constant through solver substeps. Springs use the same loads to predict motion.

Use `simulate` with a `forces` array to replace the schedule for one run via CLI, MCP or SDK. Pass `[]` to remove all scheduled loads for that run. Samples with a schedule include `appliedLoads` keyed by body, with world `newtons` and `torqueNmm` for the most recent tick. Tick zero is empty. Gravity, contact, spring and impulse effects are excluded.

```ts
world.force({ target: 'ball', newtons: [0, 0, 1], ticks: 12 })
world.step()
console.log(world.appliedLoads())
```

Live requests start at the next step and last 1 to 12000 ticks. Disabled bodies skip ticks while the schedule advances. Resetting a pose leaves the clock unchanged. Native and Rapier share timing and units. Small differences in integrated poses are expected.

## Capture a simulation tick

With the [marble scene](../examples/physics.json) loaded, pass `capture: true` to `simulate`. The returned `capture` is a request for an editable still pinned to the source revision, even if another agent edits the project before the next call.

```ts
const run = await studio.call('simulate', {
  backend: 'native', steps: 120, stride: 120, capture: true,
  stop: { kind: 'contact', pair: ['tray', 'marble'], phase: 'begin' },
})
const request = run.capture!
const still = await studio.call('sample', request)
const shot = await studio.call('render', { ...request, backend: 'cpu', denoise: true })
const gap = await studio.call('surface_gap', { ...request, first: 'marble', second: 'tray' })
```

The request contains `revision` and `simulation`. Inside `simulation`, `tick` is the final completed step, including an early breakpoint or the requested end on a miss. The simulation backend and any temporary force and impulse arrays travel with the request. Empty arrays clear the corresponding saved schedules. The top-level render backend selects the image renderer independently. `support` also accepts the request with its normal plane and object arguments.

The native marble example reports contact during tick 12. By its end the marble has rebounded, leaving a measured mesh gap of about 2.10 mm. This captures the solver's end-of-tick pose. Use the [native impact estimate](#native-impact-estimate) below to capture the approach before rebound.

For a known tick call `sample` with `{"simulation":{"tick":12,"backend":"native"}}` or use `freezeSimulation(scene, {tick:12, backend:'native'})` from the SDK. Ticks range from 0 through 12000. The engine replays from spawn, samples animation at tick times dt and bakes an editable scene without simulation state. Keep the originating workspace and revision available until you save the returned scene. Omit `time`, `freeze` and `replay` when passing `simulation`. Standalone simulation does not run game rules. Use [sandbox replay capture](SANDBOX.md#debug-a-replay) for games.

### Export a captured simulation

Both `simulate` and `refine_physics` accept temporary scene `changes`. Run-specific solver, medium, force and impulse options apply after the patch. A simulation capture includes any patch, so the saved revision can stay unchanged.

Pass the capture to `export` for a static editable project and GLB, or add `format` for `cad`. With no playback fields, `export` preserves the live project. Keep a saved render ID separate from scene edits and playback. Add [motion settings](SHOT.md#bake-a-recorded-game-or-simulation) to bake the simulation through the capture tick. Omit single-time selectors `time` and `freeze` for a motion bake.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/physics.json >/dev/null
  npm run -s x simulate '{"changes":{"parts":{"marble":{"position":[-40,0,35]}}},"backend":"native","steps":60,"capture":"impact","stop":{"kind":"contact","phase":"begin","pair":["marble","tray"]}}' > "$AGENTIC3D_HOME/run.json"
  node -p 'JSON.stringify(require(process.env.AGENTIC3D_HOME+"/run.json").capture)' | npm run -s x export -
  node -p 'JSON.stringify({...require(process.env.AGENTIC3D_HOME+"/run.json").capture,format:"step",material:"brass"})' | npm run -s x cad -
  node -p 'JSON.stringify({...require(process.env.AGENTIC3D_HOME+"/run.json").capture,fps:60,denoise:true})' | npm run -s x movie -
)
```

The movie samples from spawn to the requested tick, including a final pose by default. An explicit duration trims playback or holds the captured pose. The video clock stays at constant FPS. For a native impact estimate the captured frame shows the fractional pose within its tick. Use the returned impact time for timing measurements. The SDK iterator `simulationFrames(scene, simulation, ticks)` takes an already patched scene, the capture's simulation object and nondecreasing integer ticks through the capture tick.

### Native impact estimate

Run [the comparison](../examples/impact.ts) to see a marble touch a tray and rebound within a single tick. Use an isolated project directory to leave your current history untouched.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/physics.json
node --import tsx examples/impact.ts
npm run -s x simulate '{"backend":"native","steps":120,"stride":120,"capture":"impact","stop":{"kind":"contact","phase":"begin","pair":["marble","tray"]}}'
```

Use `capture: "impact"` with native standalone simulation and a contact begin breakpoint. Send the resulting `capture` directly to `render`, `sample`, `surface_gap` or `support`. The pinned request includes `simulation.impactPair`. The frame list, motion peaks, contact list and breakpoint still describe completed ticks. A miss or a contact without a bracketed free trajectory returns `impact: null` and omits the capture. Rapier and game replays support end-of-tick captures.

- `impact.seconds` measures time since spawn. `fraction` runs from zero to one within the reported tick.
- `normal` points from the second body toward the first. `points` are world-space collider contact points in mm. An existing penetration at substep start can give a positive `overlapMm`.
- `world.step([first, second])` in the SDK advances a full tick and returns the estimate with world transforms when available. The live world continues from the ordinary tick end.

The native solver tests the pair at each free substep endpoint, then bisects a detected crossing up to 32 times using copies of the bodies. Dynamic motion uses the same acceleration and rotation integration as the normal step. Driven bodies follow their interpolated paths. The frozen scene samples attached objects, animation and lighting at the estimated time.

For this isolated example, the first contact estimate is 0.094712398 s. Free fall through 44 mm under 9810 mm/s² predicts the same value to nine decimal places. The measured mesh clearance is below 0.000001 mm. At tick end (0.1 s) the gap is 2.0964 mm. These figures describe one fixture. Collision shapes can differ from visual meshes. Secondary contacts created by constraint corrections, crossings outside the sphere sweep and multiple crossings within one substep can be missed or misordered. The estimate uses the solver's contact tolerance.

## Quadratic drag

Use the same medium in native and Rapier scenes. Each entry gives a dynamic body's effective drag area (drag coefficient times reference area) in square millimetres. Set flow in world mm/s and density in kg/m³. The following simulation request compares the marble in moving air against the saved project without editing it.

```json
{"steps":120,"stride":20,"observe":["marble"],"capture":true,
 "medium":{"densityKgM3":1.225,"flowMmS":[3000,0,0],"dragAreaMm2":{"marble":120}}}
```

A simulation override replaces the entire medium. Pass `null` to disable it. Capture preserves that choice. Omit the override to use the scene setting. Unlisted bodies experience no drag. The same force system runs in games.

The solver samples relative velocity after scheduled impulses at tick start. In SI units, force is half the density times effective area times the magnitude of relative velocity times the vector (flow minus body velocity). The load acts through the center of mass. Inspect `appliedLoads` for the combined drag and commanded forces. Each fixed tick caps drag impulse at the relative momentum to prevent drag alone reversing the relative velocity. Reduce the timestep for accuracy in dense media.

The [analytic fixtures](../tests/drag.test.ts) check convergence toward 5 m/s after one second coasting from 10 m/s, terminal descent at 10 m/s, stiff flow and capture replay. This model omits lift, buoyancy, wakes, angular drag and orientation-dependent area. Drone Park retains its own flight dynamics.

## Mechanical energy

Use `openPhysics(frame, {energy:true})` and read `world.energy()`, or pass `energy:true` to `simulate` or `trace_game`. Every saved frame or game sample includes a snapshot. To pause on an unexplained gain of at least one nanojoule in a single substep, supply

```json
{"stop":{"kind":"energyGain","metric":"substep","atLeastJ":1e-9}}
```

This automatically enables accounting. Use `cumulative` for net gain since the initial state. Both modes finish the first triggering tick and identify the largest gain encountered for the selected metric, even between saved frames. Tick and substep indices start at one. A zero peak with index zero means no positive gain occurred.

All energies are in joules. `totalJ` sums rigid and fiber kinetic energy, gravity relative to the origin, rigid spring energy and fiber restoring energy. Each mobile node uses stiffness m(2πf)² and velocity from its stored displacement over the substep. Slack tension springs store zero. The monitor measures jumps at impulse, reset and enable boundaries as `inputJ`. Held forces use force dotted with center displacement, and torque work uses the mean of the endpoint angular velocities.

```text
residualJ = totalJ − initialJ − inputJ − forceWorkJ − torqueWorkJ − motorWorkJ
```

With native motors, `energy:true` on `simulate` or `trace_game` reports cumulative `motors[id].deliveredJ` and `motors[id].absorbedJ` as nonnegative magnitudes. Net work `motorWorkJ` sums delivered minus absorbed over all motors. Braking counts as absorbed mechanical energy. Electrical consumption and regeneration are outside this model. Energy monitoring rejects motorized Rapier scenes.

Use `openPhysics(frame, {onMotor(sample) { ... }})` for the underlying observations. This enables energy monitoring. Each active motor emits one record per integration interval, including internal collision subdivisions. The record contains `name`, `type`, `seconds`, `impulse`, `speedBefore`, `speedAfter` and `workJ`. Sliders use kg mm/s and mm/s. Hinges use kg mm²/s and rad/s. Work equals the final accumulated motor impulse times the mean of `speedBefore` and `speedAfter`, multiplied by 10⁻⁶. For ordinary drives the solver projects a copy of the incoming velocities onto the joint locks before measuring the initial axial speed. This excludes motion that the locks remove. The observation leaves the simulation unchanged. If the lock projection fails to converge in 64 passes the measurement falls back to the incoming speed. The final speed is measured after the coupled solve. With `predictTravel`, `speedBefore` instead comes from the start of the integration interval before external loads act. For predicted motion or when projection changes the initial speed, `speedBeforeSolve` records the raw speed just before the coupled solve. This keeps an opposing load from producing apparent motor work on a stationary shaft. Midpoint work remains an estimate during changing loads and contact. The impulse excludes passive joint limits and contacts. Their effects can change the speeds. Motor solver iterations share the same impulse budget.

See the [replay benchmark](PHYSICS-COVERAGE.md#reproduce-motor-work) and [Lean checks](../verification/README.md#motor-work) for scope and assumptions.

`peakGain` tracks the largest positive residual. `peakRise` tracks the largest positive change in residual, broken down into rigid integration after work, attachment, contact kinetic and contact potential terms. The contact stage includes position and length cleanup. Losses from damping and friction remain in the residual and can hide gains elsewhere. Work estimates, finite precision, initial penetration and discrete integration affect these values. Compare multiple step sizes and set a tolerance appropriate to the scene.

Cloth, driven supports, animated roots and dynamic fibers without a physical mass are rejected. The monitor observes solver state and shares engine mass properties. See the [proof boundaries](../verification/README.md#energy-bounds) and [brush experiment](../benchmarks/fibers/README.md#energy-balance).

For a substep stream, pass `onEnergy(reading) { ... }` to `openPhysics`. This enables accounting and delivers a fresh `EnergyReading` after each substep. Use `world.energy()` for the initial reading and `reading.samples` for the running substep count. The [Lean replay](../verification/energy.ts) uses this interface.

Use `world.strandNodes(layer)` to inspect a detached array in strand order. Each entry contains a joint and tip with world-space `positionMm`, `previousMm` and `targetMm` triples. Previous positions encode the solver velocity after contact correction. Divide displacement by the substep duration to recover velocity. The [mechanical checks](../verification/README.md#energy-bounds) use these values directly.

### Verify a mechanical snapshot

In a supported scene, add a mechanical certificate to `simulate`. For example, to inspect the second substep of tick 12 in the eight-substep brush experiment, run

```sh
npm run -s x simulate '{"steps":15,"stride":15,"certificate":{"tick":12,"substep":2,"mechanical":true,"check":true}}'
```

The CLI, MCP and SDK command share this request. Omit `substep` to use the last substep of the selected tick. The certificate is independent of frame stride. It reconstructs stored and kinetic energies at one instant. To locate a gain over time first use the [runtime monitor](#mechanical-energy), then request a certificate for the reported tick and substep on the same inputs.

The same request automatically includes rigid spring energy when the scene has springs. Version 9 selects the equation per link when any spring uses symplectic integration. Version 8 includes stored energy, [implicit impulse equations](../verification/README.md#verify-the-spring-solve), [anchor speeds and momentum transfer](../verification/README.md#verify-spring-momentum-transfer). The SDK also exposes stationary bodies through `world.motion(name)`. Scenes without springs keep the version 5 format.

See [mechanical observations](../verification/README.md#verify-a-mechanical-snapshot) for the assumptions, limits and offline checker, and the [pendulum example](../verification/README.md#verify-spring-energy) for a run with 14 cables.

### Inspect spring convergence

Pass `profile:true` to `simulate` and read `profile.springs`. The counters `sparseGroups` and `matrixFreeGroups` count successful correction solves across all substeps. Check `unresolvedGroups` before relying on a stiff simulation. `axes` counts active scalar equations, including three per point mount. `worst` identifies the largest absolute impulse residual in kg mm/s, with the tick, substep, spring name and zero-based axis. It is null if all links were skipped. A low equation residual alone cannot establish accuracy over time. Compare trajectories at smaller timesteps.

For an SDK world opened with `energy:true` or `auditSprings:true`, use `world.springProfile()` for cumulative statistics and `world.springSolve()` for the latest substep's detached observations. The latter includes zero impulse and a zero speed placeholder for a slack or coincident axial link. The public `springLoads` field still gives tick averages in mN.

Use `world.springTransfers()` to inspect each connected dynamic body in the latest audited substep. The detached records include the mass center in mm and three motion samples. `before` precedes the spring impulses, `after` comes from the backend immediately after them and `predicted` includes the solver's half-step estimate for gravity and held loads. All three precede collision resolution and pose integration. These records are available during `onEnergy` callbacks.

To inspect the worst substep, repeat the same simulation with `certificate:{mechanical:true,tick,substep,check:true}`. The pendulum example's largest error over 120 ticks was 1.20 × 10⁻¹¹ kg mm/s at tick 48, substep 1. Lean verified all 14 axis equations at that sample.

## Check timestep sensitivity

Run on a physics revision from the CLI, MCP or SDK. The command accepts the same backend, medium, forces and impulses overrides as `simulate`. The SDK also exports `refinePhysics(evaluate(scene), steps)`.

```sh
npm run -s x refine_physics '{"steps":120,"backend":"native"}'
```

Four independent worlds replay the same ticks with 1, 2, 4 and 8 substeps. The command keeps dt and scheduled inputs fixed, leaves the revision unchanged and reports the original `configuredSubsteps`. It always runs the full sweep, including when the configured count falls between levels. Budget for 15 solver steps per tick and four live worlds. Results retain peaks across all tick ends without storing a trajectory.

Each comparison reports the largest absolute difference per metric, earliest tick reaching it and object name. Rigid metrics cover dynamic centers, linear velocity, shortest rotation angle and spin. For cloth, `node` is the zero-based vertex. For fibers it is the zero-based strand with `point` selecting joint or tip. `world.strandPositions(name, buffer?)` returns packed joint XYZ then tip XYZ per strand in world mm, optionally reusing a Float64Array. A missing metric means there were no samples for that category.

`contactMismatchTicks` counts ticks whose reported contact pair sets differ. `firstContactMismatch` identifies a differing pair, tick and which substep count reported it. Cloth self-contact uses the cloth name twice. Fiber positions are compared separately from contact pairs. Differences can include changed contact timing or changed driving forces. A small difference cannot rule out a shared modeling error or an event missed by every resolution.

To compare walkers, pass `walk` and up to 16 [support watches](SANDBOX.md#walking-support) in the command or in the fourth SDK argument, e.g. `refinePhysics(frame, 90, undefined, { walk, supportWatches })`. The input drives one walker for at most `steps` ticks. Pressing action requests a jump once until released. Remaining ticks after the recording are idle. Game rules, scores and other player controllers do not run.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/skywell.json >/dev/null
  node -e 'console.log(JSON.stringify({steps:90,walk:{entity:"pip",...require("./examples/replays/skywell.json")},supportWatches:[{entity:"pip",phase:"begin",ground:"deck",triangles:[10,11]}]}))' | npm run -s x refine_physics -
)
```

All four resolutions reach the landing at tick 68. The jump starts at the beginning of tick 37. At equal elevations the predicted flight time is `2 × 118 / 450` seconds, or 31.47 ticks. With `semiImplicit`, the two coarser runs land at tick 67 and the finer runs at tick 68.

Each adjacent comparison measures peak position distance (`walkerMm`) and controller speed difference (`verticalSpeedMmS`) across all walkers. `supportMismatchTicks` counts ticks ending with different supporting bodies for at least one walker. `firstSupportMismatch` identifies the first such walker and each body's name or null for air. Use `supportResults` for individual face regions and transitions within a tick. It reports the same event windows and mismatch counts as `jointResults` below.

Pass one to 16 [joint watches](SANDBOX.md#joint-crossings) in `jointWatches`, or as the third argument of `refinePhysics` in the SDK. For example, load Return Trip and compare the first scoring mark.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/return-trip.json >/dev/null
  npm run -s x refine_physics '{"steps":260,"jointWatches":[{"joint":"shuttle","metric":"travelMm","at":54,"direction":"rising","sampling":"substep"}]}'
)
```

Set `"sampling":"solver"` to include internal subdivisions. Compare `first.fromFraction` and `first.fraction` across resolutions for a time bracket. The mismatch count only compares which ticks contain events. Two resolutions may agree on the tick and still have disjoint brackets.

Each entry in `jointResults` contains the watch, first match and count of matching ticks per resolution. `mismatchTicks` counts ticks when only some resolutions report the crossing. `firstMismatch.presentAt` lists the resolutions that detected it on the first such tick. A one-tick shift contributes two mismatches if all levels eventually detect the same single crossing. In the native example, four and eight substeps detect the mark on tick 205. One and two detect it on tick 206. The sweep applies physics inputs only. Use `trace_game` for rule actions and recorded controls.

### Compare crossing times

`firstTiming.windows` gives the absolute time range in seconds for the first observed crossing at each resolution, even when the ticks differ. Resolutions without a hit are omitted. With fewer than two hits across resolutions, `firstTiming` is null. Each bracket covers the sampled tick, substep or solver subdivision.

- `minSpreadSeconds` measures the gap between the latest start and earliest end, floored at zero. A positive gap identifies two separated windows in `separated`. Touching windows give zero.
- `maxSpreadSeconds` uses the furthest endpoints from two different resolutions. Together the bounds describe the range of possible timing differences among observed hits.
- `comparedTicks` counts ticks where at least two resolutions report a hit. `disjointTicks` counts those with positive separation. `peakSeparation` gives the earliest tick with the largest positive gap and its windows, or null when none separate.

For example, run the native Return Trip scene at 30 Hz in a temporary workspace.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  node -e 'const scene = require("./examples/return-trip.json"); scene.physics.dt=1/30; console.log(JSON.stringify(scene))' > "$AGENTIC3D_HOME/trip.json"
  npm run -s open -- "$AGENTIC3D_HOME/trip.json" >/dev/null
  npm run -s x refine_physics '{"steps":10,"jointWatches":[{"joint":"shuttle","metric":"travelMm","at":6,"direction":"rising","sampling":"solver"}]}'
)
```

All four runs reach 6 mm on tick 7. Eight substeps bracket the mark at 204.17–208.33 ms, while one substep brackets it at 216.67–233.33 ms. The minimum spread is 8.33 ms despite zero tick mismatches.

Check missing hits separately. A zero gap allows a common time within the sampled windows. It cannot establish accuracy. For repeated events, the first detected hit can correspond to different cycles if a crossing was missed. Compare against a known trajectory or measurement before choosing a timestep.

## Wheeled vehicles

Add `vehicle` to a solid dynamic body. [Canal Sprint](../examples/canal-sprint.json) has four driven wheels with front steering. Local +Y points forward, +X right and +Z up. Each of 1–16 wheels has a `mount` in mm relative to the chassis center of mass. Mark steering wheels with `steer` and powered wheels with `driven`. An optional `visual` names a unique child at the unloaded axle, one `restLength` below the mount. The engine drives that child's suspension, yaw and roll. Keep it free of animation tracks and independent bodies.

```ts
world.driveVehicle('kart', { throttle: 0.7, steer: -0.3, brake: 0 })
world.step()
const wheels = world.vehicleState()?.kart.wheels
```

Throttle and steering range from −1 to 1. Positive steering turns right. Brake ranges from 0 to 1. The last command lasts one tick including all its substeps. Without a command the car coasts with centered steering. Reset clears inputs and roll. The default `maxSteer` is 30 degrees.

A ray along local −Z checks for solid ground within `restLength + radius` mm at each substep. Collision layers apply. The spring rate `stiffness` in N/m and damper `damping` in N·s/m apply per wheel. The controller shares `driveN` among powered wheels and `brakeN` among all wheels. Braking takes priority when the requested braking force is positive. Lateral grip opposes sliding. Combined tire force is limited by normal load times road friction times `grip` (default 1). A dynamic surface receives the opposite force at the contact point.

The `vehicles` field in simulation samples and game traces records the controls and wheel state. Each wheel reports `ground`, `compressionMm`, `steerDeg`, accumulated `rollRad`, `normalN`, signed longitudinal `driveN` including braking, and `lateralN`. Ground and compression describe the start of the last substep. Force readings describe that substep. `appliedLoads()` excludes the tire reactions.

The wheels are massless. A single ray can miss curbs and narrow obstacles. Roll follows ground speed without independent wheel inertia, an engine, gearing or a calibrated tire slip curve. Energy auditing rejects vehicle scenes because the ledger lacks suspension energy and motor work.
