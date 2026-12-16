# Physics capability review

The [standalone Rust command](../native-agent/README.md#simulate-without-node) covers discrete box, sphere and cylinder dynamics in unanimated assemblies. The [adaptive scheduler](../portable/rigid/src/world/continuous.rs) also supports continuous detection for all six pairings of spheres, boxes and cylinders, including rotating boxes and tilting cylinders. The [rotation search](../portable/rigid/src/world/arc.rs) bounds the deviation from the chord between sampled poses. It combines fixed-direction support tests with cylinder rim bounds. Its analytic test rotates a box from 44° to 46° past a wall placed at the corner reach for 44.5°. The test requires the first impact at one quarter of the tick after 32 earlier candidates miss. First-entry timing is optional. A regression test checks a 6 mm radius sphere travelling 150 mm in one tick against a stop at x = 54 mm. Starting at x = −40 mm, the centre reaches x = 48 mm at 88/18000 seconds and ends at x = −14 mm after an elastic rebound. The playback test checks the intermediate key and final translation. Its [World](../portable/rigid/src/world.rs) runs integration, pair detection, contact resolution and rolling directly. The broader inventory below includes workflows that still need the full host.

After building the release CLI and running `npm ci` and `npm run rigid:build`, run `node --import tsx tools/native-physics-parity.mjs`. The [comparison](../tools/native-physics-parity.mjs) checks motion, contacts, solver counters and final poses against the full host while the Rust subprocess runs with an empty PATH. Both use shared kernels, so agreement tests orchestration and leaves physical accuracy to separate verification.

This checklist counts workflows an agent can request through Agentic3D's scene format, commands or live world API. It includes both backends and shared engine layers. A dependency's private API does not count. Each row has equal weight for this inventory. The choice of rows favors interactive scenes, asset dynamics and agent verification. It gives no percentage of another library's implementation or physical accuracy.

## Execution model

For the native backend, [the game and SDK adapter](../src/physics/world.ts) sends a complete authored substep through `world_v4` for up to 256 primitive bodies. Version 4 adds the disabled flag to the existing push word. Earlier entry points remain available. Disabled bodies stay in their original slots without advancing or generating contacts. Desktop uses the Rust addon. Offline HTML uses the same Rust implementation compiled to WebAssembly. The packet includes layer masks, world-axis rotation constraints, external forces and moments, transforms and velocities. The [standalone force scheduler](../native-agent/README.md#apply-scheduled-forces) supplies the same integrator for simulations and GLB playback. The host retains resting contacts and handles resets between calls. The [Rust impulse kernel](../portable/rigid/src/world/impulse.rs) applies velocity and spin changes immediately. The next interval rechecks pushed face contacts before drift. Audited runs retain the host contact observer. [Saved impulse schedules](../native-agent/README.md#apply-impulses) run in the standalone CLI and animated GLB export.

The detailed host path still handles joints, cloth, meshes, compound or driven bodies, restitution curves, impact audits and probes requiring intermediate observations. A rejected interval leaves the host state intact for that path. The parity script checks that each eligible substep uses the addon, mirrors each input through WebAssembly and compares the resulting game world with the separately orchestrated impact-audit path. The browser and SDK still use TypeScript to coordinate game rules. The standalone Rust player runs its supported sandbox rules without Node.

With Chrome and Electron installed, run `TEST_CHROME=1 TEST_DESKTOP=1 node --import tsx --test --test-name-pattern '65-body contact win|timed force wins|held directional' tests/rigid-rust.test.ts` on macOS to exercise offline replay and the packaged desktop app.

The scene field `physics.backend` defaults to `rapier`. The [Rapier adapter](../src/physics/rapier.ts) loads the WebAssembly solver through `@dimforge/rapier3d-compat`. The identifier `native` selects the [Agentic3D rigid solver](../src/physics/native.ts), which currently mixes JavaScript and Rust. For at least 16 moving colliders and 64 total, [Rust](../portable/rigid/src/lib.rs) builds ordered candidate lists for discrete and swept contacts. Node loads a host Node-API addon. Offline games embed WebAssembly. Smaller scenes and dense lists exceeding 32 pairs per moving collider on average use direct traversal in Rust for discrete contacts and continuous queries. The sweep counters in diagnostics refer to discrete passes. The [normal solver](../portable/rigid/src/normal.rs) also runs in Rust for eligible coupled contact, joint and spring blocks of two or more rows. It assembles the sparse response matrix, factors it and checks load bounds, active-set changes and residuals. The normal and friction solvers share the same signed linear and angular response calculation. A thread compares the full packed geometry before reusing a cached matrix and factor.

The [contact frame kernel](../portable/rigid/src/contact_frame.rs) builds normal and friction rows for an entire rigid manifold in Rust on native and WebAssembly. The host maintains a packed copy until relaxation and impact reporting finish. The [comparison](PHYSICS-BENCHMARK.md#contact-frame-construction) covers moving supports, compound bodies, dense contacts and motor loads. Rust classifies sustained contacts and checks rolling support geometry. The host identifies candidate shapes and coordinates the simulation loop.

The [constraint island kernel](../portable/rigid/src/islands.rs) groups contact, spring and joint rows through shared moving bodies. It preserves original row order when choosing a starting row and visiting neighbors, then traverses each island breadth first. A shared fixed floor cannot connect otherwise independent stacks. The host maps object identities to dense endpoint IDs and reports links to joints, active drives and transient contacts. Rust selects independent groups, joint-linked groups and candidates for sustained motor refinement. A candidate must have at least two rows, all sustained, and include a driven body. The sparse solver still checks coupling and factorization limits.

The internal `islands_v1` interface accepts up to 65,536 rows. Each triple contains two endpoint IDs and a bit mask. Zero denotes a fixed or omitted endpoint. Bits 0, 1 and 2 mark joint linkage, active drive and transient contact respectively. The return value is the group count or −1 for invalid input. The result buffer starts with the zero-based row permutation. Each following pair gives a group length and kind (0 independent, 1 linked, 2 candidate). The native and browser bindings reuse scratch memory. The [graph tests](../tests/contact-groups.test.ts) compare both bindings with an independent neighbor scan.

The [spring assembly kernel](../portable/rigid/src/relax/refinement/links.rs) uses one `spring_v1` buffer per world. Its eleven header values are body count, link count, timestep, three gravity components, minimum axial length, three output slots and an energy query flag. Each 53-value body record starts with the same inertia layout as free motion. Each 37-value link record includes the local endpoints, stiffness law and enabled state, then 23 output values for world anchors, impulse, load, axis count and up to three sets of separation, speed, impulse and residual. An energy query writes only header slot 7. A solve replaces the predicted velocity fields and publishes link results after checking the batch.

The host uses `normal_v3` for independent normal corrections and prepared geometry (modes 0 and 1). Mode 2 remains a direct test interface for preassembled spring rows. Its six-value header holds row and body counts, mode and three diagnostics. Axis data precedes accumulated loads and six velocity components per body. Rust remeasures residuals after applying corrections.

The internal `normal_v2` packet starts with the row count and a preparation flag. Each row carries a 19-value impulse axis, load cap, hard-lock flag, compliance and tangent flag. Frictional rows append two tangent axes. Four arrays hold current loads, residuals, corrections and the active mask. Preparation checks whether any tangent impulse can change a normal speed, including a neighboring contact on either body. Coupled groups and graphs beyond the work budget fall back to the existing iterative path. Rebuild native and WebAssembly kernels together with `npm run rigid:build`.

The [contact benchmark](../benchmarks/physics/rigid-contacts.mjs) against acbc49f matched contacts, poses and diagnostics for 610 ticks. Two 32-payload scenes exercise both contact orders with 63 normal block solves each across nine ticks. For the subsequent 50 steps, the forward order took 50.37 ms versus 50.11 ms before migration and the reverse order took 49.60 ms versus 51.27 ms. These are medians of three benchmark runs on macOS arm64 with Node 24. The differences are small relative to run-to-run variation. The [binding tests](../tests/rigid-rust.test.ts) check off-axis impulses against measured velocities, compliance changes, tangent coupling, bounds and redundant locks.

The [coupled friction solver](../portable/rigid/src/friction.rs) builds its own response matrix and solves for normal and tangent impulses in Rust. It uses [banded elimination](../portable/rigid/src/band.rs) with a reduced system for bodies shared by many contacts. Both contact-only friction refinements and coupled joint corrections use the [Rust layout planner](../portable/rigid/src/friction/layout.rs). It orders rows, promotes shared bodies and checks the work budget. Rust remeasures trial velocities and applies increments before publishing accepted results. A rejected block leaves the existing scalar solution in place.

The [Rust iteration loop](../portable/rigid/src/relax.rs) batches the preload and velocity passes for independent contacts. Each batch carries the current endpoint velocities, angular velocities, Jacobians, loads and limits. The [independent contact solver](PHYSICS-BENCHMARK.md#independent-contact-recovery) checks each final impulse change, groups unresolved contacts and applies normal or friction corrections before returning updated motion, loads and diagnostic counters. Only the scalar reference binding still reports pending rows to its caller. Fixed endpoints retain their prescribed velocity. Axis-aligned batches with zero normal torque can skip zero coefficients. Oblique normals and contacts with a moment arm use the full equations. The adapter checks 96 cases against individual scalar rows and compares native and WebAssembly results in `tests/rigid-rust.test.ts`.

The [joint solver](../portable/rigid/src/joint.rs) interleaves contacts, bilateral locks, stops and motors in Rust. It handles [sustained-load refinement](../portable/rigid/src/relax/refinement.rs) inside the pass loop. After the initial 16 passes Rust [selects coupled corrections](PHYSICS-BENCHMARK.md#coupled-correction-schedule). The [coupled solver](../portable/rigid/src/relax/coupled.rs) assembles the matrix packets, iterates the nonlinear drive law and accepts or discards the entire correction. The [mount kernel](../portable/rigid/src/joint/mount.rs) transforms both anchors and frames, evaluates rotation restrictions, constructs lock directions, projects the motor response and retains the corresponding unscaled reaction vectors. The [pose kernel](../portable/rigid/src/joint/pose.rs) solves lock and stop displacements, updates drift velocities and applies bounded rotations on desktop and WebAssembly. The [Rust projection loop](PHYSICS-BENCHMARK.md#joint-projection-scheduling) schedules sequential passes and detects when to request coupled corrections. The [coupled pose solver](PHYSICS-BENCHMARK.md#coupled-joint-projection) uses the starting Jacobian for drift and the current Jacobian for positional repair. The [Rust velocity solver](PHYSICS-BENCHMARK.md#coupled-velocity-correction) computes sustained contact weights, assembles coupled velocity rows and updates accepted impulses and reactions. The [Rust motor controls](PHYSICS-BENCHMARK.md#motor-controls-and-observations) derive gains and bounds, measure residuals and evaluate free motion. Pose and velocity solving share a hinge coordinate. The host updates targets, selects scheduling candidates and formats reaction history. The [velocity drive](../portable/rigid/src/drive.rs) shares its capped exponential integration between prediction and the solver. Both bindings accept the same double-precision buffers. The native joint solver borrows the buffer synchronously. The WebAssembly joint solver shares a view of its private Rust allocation with the host. Run `node --import tsx benchmarks/physics/motors.mjs` to check energy and replay timing at four substep counts.

Run `node --import tsx benchmarks/physics/rigid-joints.mjs` for 200 steps without game inputs, excluding startup. On macOS arm64, compare e9ce6cc with the Rust joint and motion kernels. Both versions used their own release build. Two runs per version in baseline, current, current, baseline order gave the following medians across 11 measured trials after four warmups.

| Scene | Baseline (ms) | Rust joints and motion (ms) |
| --- | --- | --- |
| Return Trip | 5.35, 6.51 | 8.15, 9.04 |
| Dial Catch | 123.58, 123.70 | 141.59, 148.79 |

These small scenes show a regression. The whole-step measurement includes conversion and scheduling and does not isolate kernel cost.

The [sliding and rolling verifier](PHYSICS.md#verify-sliding-and-rolling) uses `rolling_reference_v1` in Rust. The solver separately uses `rolling_v3`, with signed radius at offset 0 (positive sphere, negative cylinder, zero for midpoint only) and effective friction at offset 26. Rebuild both targets with `npm run rigid:build`. With native `contactTiming: "entry"` for an isolated sphere or sideways cylinder on a stationary box face, the pose update accounts for sustained straight sliding and transitions to rolling within the step. It checks the solved velocity and spin changes before distributing friction across the step. Existing entry-mode scenes with sustained sliding can travel different distances. Default timing preserves the original sliding behavior.

The [rotation bounds kernel](../portable/rigid/src/motion/bounds.rs) computes normalized angular speed and curvature bounds for active collider roots. The `bounds_v1` batch uses one 22-value mass record plus orientation, spin, moment and two outputs per root. Prescribed motion uses kind 4. The scheduler shares the inverse inertia bound. Pose probing, the search for a clear pose and recursive arc subdivision remain in the host. Rebuild native and WASM bindings together with `npm run rigid:build`.

The [motion kernel](../portable/rigid/src/motion.rs) steps all dynamic rigid bodies in one batch. The host caches mass properties for the life of the world. The kernel integrates translation under constant acceleration, splits torque across the rotation and transports angular momentum through the midpoint orientation. It supports diagonal and full inertia tensors, free and locked rotation and world-axis rotors. Collision previews use the same equations on a copy. Run `node --import tsx verification/rotation.mjs` to sample 4,096 free trajectories against the rotation bounds. The repeated-step test in `tests/rigid-rust.test.ts` compares both bindings and independently reconstructs angular momentum.

The [kinematic path kernel](../portable/rigid/src/motion/path.rs) prepares moving colliders once per tick. It computes shortest-arc angular velocity, the travel bound used for collision subdivision and the center velocity for an offset pivot. A live batch commits displacement from the previous substep. An indexed collision probe samples a single path and leaves that displacement baseline intact. The host still evaluates the authored target poses.

The [Rust tick scheduler](../portable/rigid/src/motion/schedule.rs) selects the common time grid and advances through collision splits. It considers both unpowered and predicted travel, moving obstacles, motor rates, available effort and proximity to travel limits. The [motor travel kernel](PHYSICS-BENCHMARK.md#motor-travel-and-load-projection) computes temporary drive motion and restores physical momentum. The host supplies body state, load vectors, target settings and eligibility for settling, then dispatches the resulting intervals. The 512-step cap includes impact tails and also applies to settled motor requests. Each world keeps one scheduler buffer. Worlds without CCD and motor sampling reuse an unchanged single interval. Packing still costs time and this change carries no speedup claim.

The internal `schedule_v3` command at index 7 starts a tick (0), clips the proposed interval at a hit fraction (1) or advances to the remaining tail or next cell (2). The host queries crossings against the full proposal and restores predicted velocities before integration, including on errors. Rust returns durations in seconds and the normalized endpoint used by kinematics, audit records and interior observers. The [comparison](../benchmarks/physics/rigid-contacts.mjs) against 1445878 matched contacts, transforms and diagnostics across 613 ticks. Three independent grazes exercised a sphere, box and cylinder in one grid cell. The final impact probe also matched the previous solver, including its time and poses.

Each world keeps fixed-size motion, path and joint projection buffers across steps. Node borrows typed arrays. In WebAssembly each fixed buffer is a view into an isolated instance's Rust allocation. The bindings must refresh views after any memory growth. A probe of free motion uses separate scratch space. Each joint projection or velocity call exchanges body state once, including when Rust performs coupled refinement. Dynamic state still passes through the host for contacts and external forces. Each private instance also has a startup and memory cost.

Run `node --import tsx benchmarks/physics/rigid-motion.mjs` to isolate the WebAssembly copy cost under Node. In one macOS arm64 run the medians for 1, 32 and 256 bodies fell from 0.169, 3.73 and 30.67 µs per call to 0.106, 3.46 and 27.70 µs. The benchmark checks identical output for copied WebAssembly, resident WebAssembly and native Rust. It excludes startup and conversion between body objects and buffers.

Run `node --import tsx benchmarks/physics/rigid-joints.mjs --paths` to include host work. Two baseline runs at cd2c336 and two current runs in the same order as above showed mixed results. Sun Arcade took 2.75 and 2.33 ms before, then 2.32 and 2.54 ms with the Rust paths. Tidal Crossing took 1.65 and 1.49 ms before, then 1.85 and 1.64 ms. Neither fixture establishes a consistent end-to-end speedup.

Run `npm run rigid:build` before using this backend, including for small worlds. For a custom native-only browser build, set Vite's `define` to `await rigidDefines(true)` from `src/portable/files.ts`. This embeds the module and excludes Rapier. Offline HTML games already include this setup.

The [box solver](../portable/rigid/src/boxes.rs) tests the six face normals and up to nine nonzero cross products. Strict separation, stable contact features and maximum clearance use the same axes. Face clipping, closest edge points and overlap depth run in Rust. Box sweep mode 4 intersects up to 15 projected intervals inside Rust and returns one time or a miss. Mode 3 retains the earlier projection API. The shared walking controller also calls the kernel for rectangular walkers at rotating box gates, including in Rapier games. Custom browser bundles for those games need `await rigidDefines(false)`.

Run `node --import tsx benchmarks/physics/rigid-boxes.mjs` for 20,000 seeded pairs. An optional argument names a trusted prior studio checkout with dependencies installed. The benchmark then compares signed gaps, normals, contact point order, depths and sweep times exactly before timing full contacts and sweeps separately. Against the box implementation in de9faaf, all sampled results agreed. With Node 24 on macOS arm64, medians for the 20,000 full contact queries were 13.45 ms before and 4.59 ms after. These numbers exclude broadphase and solving the contact impulses.

The [box-cylinder solver](../portable/rigid/src/boxes/cylinder.rs) shares the box pose and manifold buffer. A broad face containing the cylinder projection uses analytic cap, side or rim support. For corners and edges, the nearest projected point of the height-clipped box sets the phase of a 128-sided inscribed prism. The maximum radial shortfall is r × (1 − cos(π/128)), about 0.0302% of the radius. The solver clips the supporting feature against the separated box and returns up to four points. The [Rust tests](../portable/rigid/src/boxes.rs) check grazing corners and offsets of ±10⁻⁷ mm at 63 angles.

Run `node --import tsx benchmarks/physics/rigid-box-cylinder.mjs` for native and WebAssembly parity and support containment. An optional argument names a trusted checkout of db57026 with dependencies installed. On Apple silicon with Node 24 the two Rust targets agreed exactly across 4,000 queries. Hit decisions, point counts and order matched the earlier TypeScript solver. The maximum point shift was below 2.3 × 10⁻¹³ mm. Seven-trial medians for 2,000 mixed queries improved from 11.95 to 3.77 ms. The 2,000 floor contacts slowed from 0.57 to 0.76 ms including the per-pair bridge. Future batching must preserve solver order because positional corrections can change the next contact.

The [continuous collision solver](../portable/rigid/src/crossing.rs) intersects linear or quadratic paths against fixed-orientation box axes, skew cylinder prisms and individual mesh triangles. A tangent can be an isolated point. A curved path can leave an obstacle and return, so the solver keeps disjoint intervals until all axes agree. Sphere paths search the minima of squared separation. Sphere against box casts split the path at face crossings to distinguish corners, edges and faces. An exact tangent at a minimum now returns that time directly to avoid premature hits from rounding. The [cylinder solver](../portable/rigid/src/crossing/cylinder.rs) advances a separating plane for rounded cylinders, parallel cylinders and box-cylinder paths. Tilted boxes use projected edges and cap intersections. Their clearance query uses the same planes as the sweep. The host still splits the tick.

The [Rust cylinder pair solver](../portable/rigid/src/crossing/poly/pair.rs) uses circular caps and sides for parallel axes. Above the parallel threshold, the contact, gap and translation solvers share the separating axes of two inscribed 64-sided prisms. The clearance query takes the strict minimum penetration. Contact generation prefers the first axis within 2 × 10⁻⁸ mm of the minimum to stabilize ties. If clipping that feature gives no points, it retries with the strict minimum. This recovers a near-parallel contact missed at 0.054647 mm penetration. Rust also bounds the error from rotating the common perpendicular. An infinite bound requests subdivision near parallel alignment.

Run `node --import tsx benchmarks/physics/rigid-cylinders.mjs` to compare native and WebAssembly contacts, including ordered points, clearance and directional support. Append a trusted checkout of 4d747e0 for the earlier implementation. In 4,000 seeded queries the new targets agreed exactly. Against the previous implementation one contact was recovered, 63 tilted pairs changed point order and the largest nearest-point displacement was 3.20 × 10⁻⁷ mm. Changes in support order may affect iterative impulse results. On Apple silicon with Node 24, seven-trial median times for 2,000 tilted pairs were 14.42 ms versus 67.86 ms previously. The corresponding parallel batch took 0.37 ms versus 0.39 ms. These timings cover discrete queries including the host adapter.

The [Rust mesh queries](../portable/rigid/src/crossing/mesh.rs) keep positions, face indices and a balanced tree in a buffer per immutable geometry. Terrain tiles use grid ranges instead of the tree. Each translating sweep checks candidate faces in one native or WebAssembly call. By default Rust defers the pair to discrete response when a primitive touches any face at either endpoint. The `mesh_v2` binding adds mode 5 for native entry timing. It checks the starting neighborhood for contact, shares the projected separation calculation with the primitive dispatcher and searches for the earliest triangle hit even when another face overlaps at the end. Rebuild both bindings with `npm run rigid:build`. The [mesh patch solver](../portable/rigid/src/crossing/mesh/patch.rs) clips triangles against the box or inscribed 64-sided cylinder, merges supports with matching depth and normal across seams, and returns up to four separated points in world coordinates. Rotation probes reuse the same Rust support and separating axes. The host still samples poses and searches the time interval.

Run `node --import tsx benchmarks/physics/rigid-mesh.mjs /path/to/built/studio` with a trusted checkout and its own addon. The script checks hits, times, depth, normals and ordered supports before measuring warmed batches. With 6da1b8f as the baseline on Apple silicon, 360 contact queries differed by at most 1.8 × 10⁻¹⁵ and all 360 sweep results matched exactly. A batch of 60 box contact queries took 0.042 ms compared with 0.091 ms previously. For 60 cylinder contacts the median fell from 0.986 to 0.264 ms. Sphere contacts varied from 0.094 to 0.097 ms for 240 queries. These are single-machine measurements of the query path.

The earlier index migration compared 6da1b8f against 1aed4d3. On Apple silicon with Node 24, 360 contacts and 360 sweeps on a rotated 512-triangle surface matched the prior results exactly. Median times for 240 warm sphere queries fell from 0.214 to 0.094 ms for nearest contacts and from 22.99 to 6.37 ms for sweeps. This excludes index construction, polygon queries and the rest of the simulation. The terrain test below includes construction. Copying the grid on first contact increased that call from 0.020 to 0.171 ms. The next 200 steps fell from 2.55 to 1.65 ms.

The [discrete contact pass](../portable/rigid/src/contacts.rs) keeps collider rows and joint exclusions in a reusable buffer. It visits moving bodies in order, checking fixed bodies before later moving bodies. Each accepted primitive contact updates positions before the next test. The host replays corrections in the same order so constraint lever arms and audit receipts see the right poses. Each collider links to its next sibling in a ring. Rust translates the entire assembly before checking another pair, including across page boundaries. It samples both restitution curves at the closing speed and averages the coefficients. A mesh query ends the page. On a hit the host submits the normal and overlap to the same projection code without advancing the cursor. A resolved pair can be projected again without receiving a second bounce.

The internal `contacts_v3` packet stores one friction coefficient per collider at offset 21 of each 23-word row. The last word remains the broadphase bound. Each 59-word contact record ends with the arithmetic mean friction, maximum speed threshold and a flag for potentially elastic pairs. The same projection computes them for primitives and resumed mesh hits. Resting face pairs retain the coefficient until the next integration or reset, so pre-drift pushes use the same material. Rebuild both bindings with `npm run rigid:build` after updating. The saved scene format is unchanged.

Run `node --import tsx benchmarks/physics/rigid-contacts.mjs /path/to/built/studio` with a separate build of e508c3d. All three runs on macOS arm64 with Node 24 matched per-tick contacts, transforms and diagnostics across 633 ticks and 4,947 contacts. The 90 new sliding lanes include all nine primitive shape orders and compare a selected impact record. Median times for the next 50 steps on the existing 18-body, 180-body and compound curve scenes were respectively 3.69, 32.89 and 73.54 ms versus 3.71, 32.86 and 74.20 ms. The results do not establish a general speedup.

The [contact response kernel](PHYSICS-BENCHMARK.md#contact-response-and-rolling-support) calculates signed point speed including spin, evaluates each material curve and sets the velocity target in the same Rust call. At or below the acceleration threshold the target is zero. Above it the closing speed is multiplied by the mean of the two coefficients. A positive target excludes sustained support. Positional correction uses travel over the interval, so its speed can differ. The older `targets_v1` binding uses the same Rust evaluator. Audit and calibration code retain a separate reference implementation.

The [comparison](../benchmarks/physics/rigid-contacts.mjs) against a separately built 3e17019 matched contacts, transforms and diagnostics at every checked tick across 14 cases (613 ticks and 3,147 contacts per run). On macOS arm64 with Node 24, the compound curve case took 77.95 ms versus 77.52 ms before migration for the following 50 ticks. The 18-body and 180-body lanes took 4.08 and 35.62 ms versus 4.15 and 35.19 ms. These are medians of three benchmark runs, each using seven alternating-order timed samples after two warmups. There is no consistent speed gain. The [second-wall replay](../tests/rigid-rust.test.ts) exercises interpolated restitution on the native addon and in an offline Chrome game with `TEST_CHROME=1`.

Worlds with at least 64 colliders and 16 moving bodies reuse the sorted sweep. Over 32 candidates per mover on average triggers direct traversal. Output pages preserve the original candidate list even if corrections move a collider during a pass. [Native and WebAssembly tests](../tests/rigid-rust.test.ts) compare three-record pages across 180 bodies with both traversal strategies, all nine primitive orders, joint exclusions, layer masks and disabled colliders.

Run `node --import tsx benchmarks/physics/rigid-contacts.mjs /path/to/built/studio` against a trusted checkout of b5dfe54 with its own addon. Rebuild both bindings with `npm run rigid:build` when changing revisions. The earlier contacts_v2 packet added sibling links, material curves and a mesh response slot. The comparison matched contacts, transforms and diagnostics across 592 ticks, including 455 contact records in 40 ticks of paired colliders with speed-dependent bounce.

For the following 50 steps, the compound case took 76.17 ms versus 99.42 ms on b5dfe54, about 23% less elapsed time. The ordinary 18-body and 180-body lanes took 3.76 and 32.63 ms versus 3.76 and 32.58 ms. These are medians of three runs on macOS arm64 with Node 24, each alternating the two builds and taking the median of seven timed blocks after two warmups. They measure simulation only. The speedup is specific to the compound workload.

Earlier comparison against 4b31896 follows. The local Node 24 run on Apple silicon matched contacts, transforms and diagnostics at each tick across eight example scenes and two generated scenes (552 ticks). These runs use the initial physics states without player input. For 50 additional ticks on independent contact lanes the seven-trial median changed from 4.07 to 3.67 ms for 18 bodies and from 34.43 to 31.60 ms for 180 bodies. These timings include the velocity solver and host replay.

The [world dispatcher](../portable/rigid/src/crossing/world.rs) selects the earliest continuous primitive impact or departure subdivision for an entire interval. The internal `earliest_v2` binding returns −1 for no event, a nonnegative pair key for impact, or −2 minus the pair key for maximum projected separation before a return. Rebuild both targets with `npm run rigid:build`. The host updates motion, layer masks and enable state in a persistent buffer. Authored stationary poses, dimensions and joint exclusions stay resident. Rust filters by assembly owner, joint, layer and motion bounds, and dispatches translation queries in fixed-first order. Only pairs needing mesh traversal or rotation probes return to the host. Each page holds 32 deferred pairs per moving collider on average. A direct traversal can resume on the next page without truncating the search. The host compares times and then pair indices to preserve ties across pages and solver paths.

Run `node --import tsx benchmarks/physics/rigid-world.mjs` with an optional path to a trusted d2b8d61 checkout with its own dependencies and compiled addon. The comparison covered 4,000 seeded scenes, including 526 hits and 69 sphere witnesses. All split types, times and witnesses matched. The timing loop measures repeated interval searches including adapter work in already constructed worlds. It excludes integration, impulse response and frame rendering. Each cell is the median of three local Node 24 runs on macOS arm64. Each run interleaved three warmups and nine measured trials per implementation.

| Sphere and box scene | d2b8d61 (µs) | Rust dispatch (µs) |
| --- | ---: | ---: |
| 4 bodies | 1.81 | 1.13 |
| 32 bodies | 89.32 | 10.76 |
| 256 bodies, sparse | 57.35 | 37.63 |
| 96 bodies, dense | 1053.25 | 114.75 |

Run `node --import tsx benchmarks/physics/rigid-crossings.mjs` for 4,000 queries each for sphere paths, sphere against box sweeps, distance-limited casts, skew cylinder sweeps, single-triangle mesh sweeps, rounded or aligned cylinder sweeps and tilted box-cylinder sweeps. Both benchmarks accept a path to a trusted 093bac7 checkout with its own dependencies and release addon. On macOS arm64 with Node 24, all 48,000 classifications matched that revision. Box, sphere, aligned cylinder and tilted box-cylinder times agreed exactly in this sample. The largest absolute time difference for the mesh and cylinder queries was below 4e-15 of one interval.

| Local sweep benchmark | 093bac7 | Rust crossing solver |
| --- | ---: | ---: |
| 20,000 oriented box pairs | 72.74 ms | 6.20 ms |
| 4,000 skew cylinder pairs | 759.49 ms | 36.85 ms |

These are medians for pre-generated query sets including the host adapter. The runs alternate implementations, with four warmups and eleven timed trials for boxes and two warmups and seven trials for cylinders. They exclude world setup, broadphase, contact response and rendering. Full box contact time stayed similar at 4.40 and 4.44 ms.

The [sphere and link kernel](../portable/rigid/src/sphere.rs) computes signed contact against spheres, oriented boxes and finite cylinders. It also locates the deepest point of a linearly tapered segment. The [strand solver](../portable/rigid/src/sphere/strand.rs) processes up to 256 two-link strands per batch against a rigid body. Each lower link is corrected before its tip. Inspection reports penetration without applying corrections. The host selects candidate links and applies impulses in strand order. The [Rust continuous search](../portable/rigid/src/sphere/sweep.rs) brackets first penetration against translating and rotating solids. It returns a separate flag for unresolved intervals. Rotation follows a constant-speed shortest arc. Both backends use these kernels for shared features such as sensors, beams and live fiber collisions. Offline games with physics embed the rigid WebAssembly module even when Rapier steps the world.

The [two-link integrator](../portable/rigid/src/fibers.rs) keeps the rest pose, current and previous node positions, optional velocities and mesh scratch in one fixed buffer per layer. Rust initializes the links, transforms moving targets, solves implicit drag and bending, enforces lengths and tilt, restores velocities after positional correction, accumulates energy and deforms the visible mesh. The layer uses 59 doubles per strand plus six when velocity separation is enabled. Collision groups still copy nodes into their own pass buffers. TypeScript supplies carrier poses, coefficients and relative node velocities. It dispatches the resulting impulses to the active backend and records observations.

The [point solver](../portable/rigid/src/point.rs) builds the signed contact response in Rust. A shared body contributes a single combined Jacobian, including the rotational response even when the net linear force cancels. A frictional contact evaluates the normal and two tangent axes together using the same inertia calculation as rigid motion. The Coulomb solve reports sticking, sliding or a normal-only fallback for ill-conditioned inputs. [Regression tests](../tests/rigid-rust.test.ts) compare native and WebAssembly buffers for shared and separate bodies, off-axis coupling and a singular tangent block.

Run `node --import tsx benchmarks/physics/rigid-press.mjs --friction` to drop a translating plate onto a brush. On Apple Silicon, the same script at 58487c1 and with the Rust point solver measured 35.8 and 31.5 ms at 120 strands, then 80.7 and 75.6 ms at 513 strands. These are median simulation times for 240 ticks after warmup. The sampled node, contact and plate motion hashes matched across revisions.

The [attachment solver](../portable/rigid/src/fibers/attachment.rs) uses an additional 45 doubles per attached layer when node mass is enabled. It captures free displacement in the idle mesh scratch space before prediction. It combines all layers on each carrier in stable name order, solves translation and permitted spin about the combined center of mass, then adjusts node histories. Only the 19-value balance passes between layers. Mesh deformation must run outside this capture and apply interval.

Run `node --import tsx benchmarks/physics/rigid-press.mjs --attached` for two layers of unequal mass on one spinning box. With 1,024 strands per layer, the median of five timed 120-tick runs on Apple Silicon fell from 295.8 ms at 187f161 to 58.8 ms. The same script on both revisions produced matching samples every 20 ticks for both 96 and 1,024 strands per layer, including node histories, loads and body motion. These timings exclude rendering.

The [fiber pair solver](../portable/rigid/src/pairs.rs) handles self contact and interactions across layers. It freezes link bounds per pass, checks transverse masks above 2,047 links and applies corrections in sweep order. Continuous search shares the [entry bracket](../portable/rigid/src/entry.rs) with solid contacts. Free strand velocity changes stay in Rust. For coupled roots, the host consumes ordered witnesses and applies impulses through the active rigid backend before restoring link lengths. [Exact checks](../verification/README.md#connecting-equations-to-the-engine) cover 256 static and 96 moving fixtures.

Run `node --import tsx benchmarks/physics/rigid-press.mjs --pairs` and repeat with `--ccd`. These Apple Silicon medians cover 120 ticks after warmup, excluding sampling and rendering. The same benchmark script ran against c903a4c and both Rust revisions. All four hashes of nodes and layer summaries sampled every 20 ticks matched.

| Strands per brush | Continuous | Before (ms) | Rust pair passes (ms) | With Rust integration (ms) |
| ---: | :---: | ---: | ---: | ---: |
| 96 | off | 37.6 | 24.8 | 22.0 |
| 513 | off | 385.7 | 263.4 | 249.1 |
| 96 | on | 73.5 | 38.2 | 35.1 |
| 513 | on | 1570.2 | 577.0 | 568.3 |

Use `node --import tsx benchmarks/physics/rigid-press.mjs --ccd` for 240 ticks with continuous detection. On Apple Silicon the median of five measured runs after warmup fell from 444 to 289 ms for 120 strands and from 1,646 to 1,074 ms for 513 strands against 4cbb69a using the same benchmark script. The subsequent integration port measured 277 and 1,033 ms respectively. Hashes of sampled nodes and state every 20 ticks matched for both counts. These are local simulation timings excluding rendering.

Run `node --import tsx benchmarks/physics/rigid-spheres.mjs` with an optional path to a trusted prior studio checkout. All 6,000 single and 6,000 tapered queries matched b12b879 exactly in a macOS arm64 run. Single-query batches took 0.42 ms versus 0.36 ms before. Tapered queries took 5.95 ms versus 9.97 ms. These are totals for each set of 6,000.

Run `node --import tsx benchmarks/physics/rigid-press.mjs` for 240 steps of the press scene, excluding startup and observation. The median of five measured runs fell from 178 to 99 ms with 120 strands and from 866 to 451 ms with 513 strands. The latter crosses two full batches and a partial batch. Hashes of node states and reports sampled every 20 ticks matched the previous solver. These measurements do not establish performance for other scenes or hosts.

The [sheet response](../portable/rigid/src/sheet.rs) runs on native and WebAssembly. The host finds vertex-face and interior edge-edge contacts and sends up to 256 signed four-point constraints per page. An active particle contributes its previous position and inverse mass once per sheet pair per pass. The shared Rust kernel resolves the side of contact, mixes friction, limits tangential displacement and accumulates position and previous-position changes. The last page computes relaxation in first-contribution order across all pages. Both moving sheets share a scale to conserve momentum. Against a pinned support each moving vertex averages its own corrections. The host applies the results once per participating particle. Contact detection is discrete.

Run `node --import tsx benchmarks/cloth/response.mjs /path/to/built/studio` with a separately built, trusted checkout of 5a96716. This compares every exported particle coordinate, cloth summary and contact list each tick for 240 ticks each of Fold and Layers. Timing excludes position reads and world creation. The benchmark reverses execution order each round and reports median wall time over five rounds after a warmup. Rebuild both targets using `npm run rigid:build`. Run `TEST_CHROME=1 node --import tsx --test tests/sheet-contact.test.ts` for multi-page binding parity and an offline game whose win depends on two sheets touching.

On an Apple silicon Mac with Node 24, both 240-tick trials matched the reference at every tick. Median Fold time was 617.19 ms versus 639.31 ms on 5a96716. Layers took 1,536.25 ms versus 1,557.47 ms. These small differences include the host feature search and do not establish a general speed advantage.

JavaScript still handles isolated contact probes, mesh query dispatch, cloth feature search, cloth-to-rigid projection, audit and calibration material evaluation, rotating sweep control, joint pose projection, joint Jacobian construction and refinement scheduling. Run `node --import tsx benchmarks/physics/rigid-relax.mjs` for separate axial and oblique chains. This includes packing and reading back velocities. On Apple silicon the 128-contact axial chain approached the scalar loop's time. Small batches and oblique chains were slower. Reducing data conversion and retaining state across ticks remain performance work.

Run `node --import tsx benchmarks/physics/rigid-friction.mjs` to time repeated groups of 4, 32 and 128 contacts sharing a hub. Each sample resets velocities and impulses outside the timer and reuses geometry. The timed portion includes grouping, dispatch and applying the solution. This isolates a repeated solve and excludes scene traversal and contact generation.

Run `node --import tsx benchmarks/physics/rigid-sweep.mjs` after `npm run rigid:build` to time candidate generation alone against the former implementation. Both bindings run under Node in this benchmark. The [backend interface](../src/physics.ts) lets both solvers use shared controllers and tools. For example, switching backends keeps the same TypeScript walker, so a walking benchmark measures more than rigid-body solver cost.

The Rust [flight simulator](DRONES.md) and [optical analysis](PORTABLE.md) have separate native and WebAssembly build targets. Building those targets leaves the scene's rigid solver selection unchanged.

## Coverage by backend

| Where the workflow runs | Count | Scope |
| --- | ---: | --- |
| Either backend | 17 | Basic body dynamics, primitive collisions, loads, materials, filters, contacts, sensors, walking, vehicles, rays, sweeps, springs, replay, cloth, fibers, joints and motor controls |
| Native required for the full workflow | 1 | Recorded rigid impact verification, including selected Lean checks |
| Partial across the platform | 2 | Continuous collision detection and complex collider geometry |

Native plus the shared engine layers covers 18 of the 20 rows at the scopes below. Rapier plus the shared layers covers 17. The two partial rows count toward neither total. An individual scene uses one backend. The native contact verifier covers [rotation reactions](../verification/README.md#verify-rotation-reactions) and excludes scenes with joints.

## Supported workflows (18)

| Workflow | Scope and evidence |
| --- | --- |
| Simulate fixed, driven and free bodies | Fixed timesteps with translation, free rotation and [world-axis rotation constraints](../tests/rotation-axis.test.ts). [Kinematic tests](../tests/kinematic.test.ts) |
| Collide primitive solids | Boxes, spheres and cylinders. [Cylinder tests](../tests/physics-cylinder.test.ts) |
| Apply forces and impulses | Sustained, scheduled and off-center loads. [Forces](../tests/forces.test.ts) |
| Set friction and rebound | Scalar coefficients on both backends. Native also handles speed-dependent restitution. [Curve tests](../tests/restitution-curve.test.ts) |
| Filter collisions by layer | Change membership and filtering in live worlds. [Layer tests](../tests/collision-layers.test.ts) |
| Detect and inspect contacts | Query pairs and stop at a contact or motion threshold. [Monitoring](../tests/physics-monitor.test.ts) |
| Detect nonblocking trigger volumes | Both backends check relative translation and shortest-arc rotation for every box, cylinder and sphere pairing, including [offset compound members](../tests/compound.test.ts). Checks use animation keys, native CCD subdivisions and Rapier adapter angular subdivisions. Events report the substep, with at most one begin and end per pair. [Sensor tests](../tests/sensors.test.ts) |
| Drive a walking character | Steps, slope limits, ground snap, wall slides, lifts, [rotating and tilting platforms](GAME.md#tide-dial) and jumps. [Walking tests](../tests/walk.test.ts) |
| Estimate permanent dents | [Rust and WASM regional deformation](RANGE.md) from body impulses or paired contact velocities. [Tests](../tests/crash.test.ts) cover moving targets, spin and rebound. Uses illustrative material values. |
| Drive a wheeled vehicle | Raycast suspension, steering, braking, grip and dynamic ground reaction. [Vehicle tests](../tests/vehicle.test.ts) |
| Cast rays | Query [primitive surfaces](../tests/physics-rays.test.ts) and [rigid triangle meshes](../tests/mesh-rays.test.ts), including openings. |
| Sweep convex probes | Linear casts against fitted colliders and [rigid mesh triangles](PHYSICS.md#sweep-against-triangles) at sampled poses or with [constant target velocities](PHYSICS.md#predict-a-moving-obstacle). [Shape tests](../tests/shape-casts.test.ts) and [mesh cases](../tests/mesh-casts.test.ts) |
| Connect bodies with springs or cables | Compliant connections with mounted endpoints. [Spring tests](../tests/springs.test.ts) |
| Connect rigid bodies | Fixed, ball, hinge and slider constraints. [Joint tests](../tests/joints.test.ts) |
| Drive mechanisms | Hinge and slider motors, limits and live target changes. [Driven hinge trajectory checks](PHYSICS.md#check-a-driven-hinge-against-free-motion) compare angles and speeds with an unloaded reference or [scheduled torques](PHYSICS.md#check-a-hinge-under-changing-loads). Native joint residuals can [stop simulation and game replay](PHYSICS.md#check-locked-joint-axes). [Dial Catch](../examples/dial-catch.json) |
| Replay from initial conditions | Same build, settings and inputs. [Replay tests](../tests/physics.test.ts) |
| Simulate cloth | Pinned sheets with rigid contact. [Cloth tests](../tests/cloth.test.ts) |
| Simulate flexible fibers | Strand motion, friction and reaction. [Impulse tests](../tests/strand-friction.test.ts) |
| Verify recorded impacts | Exact comparisons, diagnostics and Lean checks for native rigid contacts and selected fiber impacts. [Certificate tests](../tests/contact-certificate.test.ts), [primitive geometry tests](../tests/contact-geometry.test.ts) and [joint balances](../tests/joint-audit.test.ts) |

## Partial workflows (2)

| Workflow | Boundary |
| --- | --- |
| Detect collisions between timesteps | Native checks [all six primitive pair types](PHYSICS.md#hidden-rigid-crossings) under specific orientation and motion conditions. Skew cylinder sweeps use the discrete solver’s inscribed prisms. The arc solver covers driven, tumbling and compound rotations, including cylinder pairs with changing axes or orbiting centers. The round parallel and faceted skew models can disagree near alignment. |
| Attach complex colliders | [Compound colliders](PHYSICS.md#compound-colliders) support fixed, animated and freely moving assemblies on both backends. Dynamic parts support [relative densities and mass inspection](PHYSICS.md#dynamic-compound-mass). [Fixed and animated two-sided meshes](PHYSICS.md#fixed-and-animated-mesh-contacts) support rigid contacts on both backends. [Regression tests](../tests/mesh-contact.test.ts) cover openings, rim impacts, floor seams and rotated planes. Native also detects [hidden crossings](../tests/mesh-crossing.test.ts) against fixed and [animated triangles](../tests/mesh-kinematic.test.ts) for translating and rotating primitives, including orbiting compound members. [Heightfields](../examples/terrain.json) use the same mesh path for fixed terrain on both backends. [Tests](../tests/heightfield.test.ts) check resting height and mesh rays. Native rigid contacts use [grid acceleration](#terrain-contact-timing). Freely simulated mesh colliders, mesh geometry certificates, capsules and convex hulls remain open. [Tests](../tests/compound.test.ts) |

## How to interpret the result

The [weighted rotor and loaded rail](PHYSICS.md#include-fixed-attachments) check rigid payloads against combined inertia and mass. The joint tests cover individual mounts, [independent inertia checks](../verification/README.md#effective-joint-inertia) and [two motors sharing a light link](../tests/joint-residual.test.ts). The [1,800-run sweep](../verification/README.md#linked-slider-travel) checks four native drive settings on a collinear slider chain. It compares single and redundant mounts and excludes external contacts. A separate [648-case collision sweep](../verification/README.md#linked-body-impacts) checks rigid chains struck by a sphere, including sliding and sticking. Robot dynamics accuracy and actuator calibration remain open. For a bouncing or rolling product, collider fit, material evidence and accuracy at the intended timestep matter more. Fluid simulation, GPU training environments and domain-specific flight models are outside this checklist.

Use the [physics benchmark](PHYSICS-BENCHMARK.md) separately for speed and error. The 512-body tests measure step time and repeatability. Matching final hashes across repetitions of a backend says nothing about agreement between backends or physical validity.

## Terrain contact timing

Run these commands in `studio/` to compare the same 128×128 heightfield with a generic mesh using identical triangles.

```sh
node --import tsx benchmarks/physics/terrain.mjs contact
node --import tsx benchmarks/physics/terrain.mjs ray
node --import tsx benchmarks/physics/terrain.mjs cast
```

The first case steps a native world with a sphere resting on the flat center. The other two use prepared downward probes at a fixed point, with a 0.25 mm radius for the sphere cast. Each trial opens a fresh world. The script checks the final sphere motion or the first query result against the generic tree, alternates order and reports seven-trial medians after warmup.

| Local measurement in ms | Open and prepare | First call | Next 200 calls combined |
| --- | ---: | ---: | ---: |
| Contact, generic tree | 0.72 | 4.61 | 2.63 |
| Contact, terrain grid | 0.76 | 0.171 | 1.65 |
| Ray, generic tree | 0.77 | 35.60 | 1.98 |
| Ray, terrain grid | 0.81 | 0.011 | 0.54 |
| Sphere cast, generic tree | 0.82 | 34.61 | 4.66 |
| Sphere cast, terrain grid | 0.86 | 0.019 | 1.40 |

The first generic call includes tree construction. These local Node 24 measurements on Apple silicon exclude scene evaluation and rendering. Broad casts, underside queries and many simultaneous contacts can have different costs. The [grid tests](../tests/terrain-grid.test.ts) compare ray distances to exhaustive triangle scans and exercise both backends, including rotated tiles, walking across seams and verified casts.

## Reproduce repeated query timing

Run `node --import tsx benchmarks/physics/query-watch.mjs`. A native world stays at its initial pose while the same change detector checks all slots 1,500 times. The control parses the selected batch on every reading. The prepared reader parses it once. The script checks that results agree, alternates timing order and reports the median of seven rounds after warmup.

On one Mac with Node v24.22.1 the 128-ray fan took 118.0 ms with repeated parsing and 32.6 ms with preparation. The 32 shape sweeps took 184.0 ms and 157.9 ms respectively. These measurements exclude integration and output capture. The [moving tests](../tests/local-queries.test.ts) compare sparse stops with consecutive readings on both solvers, including changes in body orientation and live filters.

## Reproduce the query grid timing

Run `node --import tsx benchmarks/physics/query-grid.mjs`. The SDK opens a native world with 512 fixed boxes, spheres and cylinders in a grid. Half the vertical paths hit. The script checks body names, hashes complete sample results, then times 40 batches per round. The median excludes one warmup round and includes seven measured rounds. To compare with commit `b2fbb52`, copy the same benchmark into that checkout.

| Work per round | Before | With early rejection |
| --- | ---: | ---: |
| 5,120 rays | 122.8 ms | 57.5 ms |
| 1,280 tilted box sweeps | 67.5 ms | 24.7 ms |

Both sample hashes matched on one Mac with Node v24.22.1. This measures sparse queries, including parsing and collider sampling. Dense scenes, single queries and the optional independent verification pass have different costs. The [boundary tests](../tests/shape-casts.test.ts) cover a hit at the last point of travel, stationary clearance and targets crossing a stationary probe.

## Reproduce the aligned box timing

Run `node --import tsx benchmarks/physics/aligned-boxes.mjs` in the studio. Each round submits 2,000 batches of 32 queries to the SDK against a single fixed box. The benchmark checks 50,000 hits across 64,000 casts, discards one warmup round and reports the median of seven rounds. This includes schema validation and pose sampling. Optional verification is off.

On one Mac with Node v24.22.1, running the same script against commit `476fcdf` and the aligned box solver reduced the median from 137.3 ms to 83.0 ms. This measures one unrotated, zero-margin workload. The [boundary checks](../verification/README.md#aligned-box-entry-at-floating-point-boundaries) cover cases where the earlier general solver reported a hit across a positive gap.

Add `--rounded` to use a 1 mm clearance margin around a box with 1 mm half widths. This keeps the outer dimensions and query count unchanged. On the same machine with Node v24.22.1, the median for this workload was 148.4 ms at `65fc0ce` and 109.0 ms with the rounded sweep. The earlier solver also reported a hit when the probe passed a face at a positive gap of 2⁻⁵⁰ mm. The [rounded boundary fixtures](../verification/README.md#rounded-box-entry) test that distinction separately from timing.

## Reproduce the shape query comparison

For moving targets, run `node --import tsx --test tests/shape-casts.test.ts tests/compound.test.ts`. The native seeded test checks 1,000 moving probes and 1,000 stationary probes against eight moving spheres by solving for contact directly in seconds. Both backends exercise crossing, overtaking, equal velocities, tied arrival times and spinning compound members. These tests check linear extrapolation. For 1,000 additional static box placements, independently computed separating axes check the overlap decision. The test projects each reported [shared point](PHYSICS.md#check-an-initial-overlap) onto both boxes’ local axes to verify containment. The benchmark below uses stationary targets.

Run `node --import tsx benchmarks/physics/casts.mjs` after `npm ci`. This compares the shared Agentic3D query directly with Rapier's WebAssembly shape cast. Switching the scene backend alone would exercise the same query twice.

The fixed seed generates 30,000 straight paths for each of six probe and target combinations. For disagreements, a separate check projects both shapes onto directions perpendicular to travel. Any positive gap proves separation throughout the path. The script flags unresolved hit decisions and reports distance differences for shared hits. In the local run, 16 of 180,000 decisions differed. All 16 were separated and Agentic3D returned a miss. Distances differed by up to 0.231 mm on shared hits.

All 83,714 Agentic3D misses returned positive [clearance bounds](PHYSICS.md#check-a-clear-path). The benchmark checked every reported unit axis by computing the two projected extents directly from dimensions and rotation matrices and testing the minimum endpoint gap. No miss was unresolved in this sample.

The benchmark emits one JSON line per pairing. On this run the [second distance calculation](PHYSICS.md#check-a-sweep-distance) bracketed all 96,286 shared hits within intervals at most 10⁻⁸ mm wide. A query wins a comparison only if its largest possible error across the interval is smaller than the other query’s smallest possible error.

| Result on shared hits | Count |
| --- | ---: |
| Agentic3D closer | 96,256 |
| Rapier closer | 1 |
| Intervals inconclusive | 29 |
| Checker unresolved | 0 |

Agentic3D was closer in all 444 cases differing by more than 0.005 mm. The largest upper estimates of distance error were 0.0000000196 mm for Agentic3D and 0.230975 mm for Rapier. These are numerical results for the specified queries, including differences in arithmetic precision. The checker shares Agentic3D’s fitted geometry. The [tests](../tests/shape-casts.test.ts) separately compare 1,000 box paths against continuous separating axes and 9,000 sphere paths against point-to-solid distance, checking interval containment for hits. This experiment covers two target orientations, one travel direction and a limited range of sizes. It does not measure dynamics, solver speed or library-wide accuracy.

### First obstacle checks

Near a grazing edge, a small normal gap can correspond to a larger distance along the path. A sphere and a capsule each selected the wrong box when a face led an edge by 0.0000001 mm. Splitting sphere paths by box feature and scaling the general convex tolerance with the closing direction fixed both reproductions. On the same 180,000-path workload the largest estimated distance error decreased from 1.70 × 10⁻⁶ to 1.96 × 10⁻⁸ mm, rounded upward.

Run `uv run verification/contact.py` for the [exact order fixtures](../verification/README.md#first-obstacle-in-a-sweep). The [shape tests](../tests/shape-casts.test.ts) also compare 500 paths through twelve boxes, cylinders and spheres against first distances computed from cross sections in both directions. The [compound tests](../tests/compound.test.ts) check that both source and target siblings participate in the comparison.

## Reproduce the jump timing check

Run `node --import tsx benchmarks/physics/jumps.mjs` in the studio. The [Beacon Steps reference](../benchmarks/physics/jumps.mjs) checks both flight modes on both backends at 1, 2, 4 and 8 substeps per tick. It tries each jump tick from 47 through 70, including takeoffs from the lower stair and attempts after the character has run off the edge.

For substep duration h, launch speed v and signed acceleration g, ballistic height change after n substeps is `n h v + g (n h)² / 2`. The compatibility mode uses `n h v + g h² n(n+1)/2`. The check solves for the descending crossing of the destination height. It checks horizontal overlap at launch and at the first substep reaching that height, then compares airborne tick samples, landing state and game outcome.

| Flight mode | Substeps per tick | Winning jump ticks on both backends |
| --- | --- | --- |
| Ballistic | 1, 2, 4, 8 | 49–67 |
| Semi-implicit | 1, 2 | 50–67 |
| Semi-implicit | 4, 8 | 49–67 |

The largest airborne height error across 384 trials was below 0.00021 mm in this run. Both solvers share the controller. This measures a straight approach to a gap. Separate [ceiling tests](../tests/walk.test.ts) predict impact time, downward speed and return to the floor from the clearance above a stationary character.

## Reproduce the vehicle checks

The [vehicle kernel](../portable/rigid/src/relax/vehicle.rs) runs 16 coupled passes per substep in Rust on the host or WebAssembly in offline games. Both native and Rapier scenes use it. Rust prepares contact axes, predicts motion and reduces forces and torques. TypeScript prepares wheel rays, submits one reusable buffer for all grounded wheels and applies the resulting loads. The Rust vehicle_v3 kernel computes suspension compression, implicit damping and spring gains, brake and drive impulses, combined grip, the final force vector and wheel roll. The solver shares predicted endpoint velocities across vehicles and moving platforms, then reads wheel roll speed after all passes. Run `npm run rigid:build` after changing the kernel. Run `TEST_CHROME=1 node --import tsx --test tests/vehicle.test.ts` for handling, moving platforms, partial ground contact and offline replay.

Run `node --import tsx benchmarks/physics/vehicle.mjs`. The [reference](../benchmarks/physics/vehicle.mjs) uses a symmetric chassis on flat ground. With mass m, gravity magnitude g in m/s², N identical springs and stiffness k in N/m, static compression is mg/(Nk) metres. Under constant straight drive below the traction limit the speed change is Ft/m. The script checks these predictions with one and four substeps on both backends and checks the friction bound during a turn.

The largest errors in the local run were below 0.000006 mm for ride height and 0.0004 mm/s for speed. These numerical checks cover this rig and force regime. Both backends use the same wheel controller.

## Reproduce the hinge check

Run `node --import tsx benchmarks/physics/hinge.mjs`. The [pendulum benchmark](../benchmarks/physics/hinge.mjs) releases a 30 mm cube from rest at 0.1 and 0.5 radians on a 250 mm arm. The reference uses the cube's moment of inertia about the pivot and the finite-amplitude pendulum period. The script interpolates five descending crossings of the vertical and measures the largest sampled horizontal displacement around the fifth return. Sampling can miss the true peak.

| Release (rad) | Backend | Period error (%) | Horizontal amplitude retained (%) |
| ---: | --- | ---: | ---: |
| 0.1 | Native | 0.01149 | 99.9969 |
| 0.1 | Rapier | 0.00021 | 99.9597 |
| 0.5 | Native | 0.00023 | 99.9876 |
| 0.5 | Rapier | 0.01368 | 99.1301 |

These local results use one substep at 120 Hz. CI also checks four substeps. This comparison covers a single passive hinge without collisions. It cannot establish the accuracy of a driven mechanism or a chain.

## Fast motion between tick endpoints

[Substep tests](../tests/joint-substeps.test.ts) launch a slider at 600 mm/s under −36000 mm/s². Its ideal position is 600t − 18000t² mm. It crosses 4 mm twice within 1/30 s. Endpoint-only observation misses both crossings. With eight substeps, native and Rapier detect them at intervals 3 and 6. Each reading matches the same backend advanced in separate 1/240 s ticks. These measurements bracket events and do not locate their exact times.

The centered hinge test advances 5 radians per tick at 150 rad/s. Both backends preserve the forward crossing through ±π with eight substeps. With one configured substep, endpoint sampling infers a backward turn. With CCD enabled, [solver sampling](SANDBOX.md#joint-crossings) captures the forward crossing at −3 rad. The predicted time is (2π − 3)/150 seconds, about 21.89 ms. Native brackets it between 21.875 and 21.956 ms and Rapier between 19.047 and 23.810 ms, rounded outward. Each watched joint ends in the same state as its unwatched control.

At 440 rad/s in the same fixture, the original Rapier adapter reported about 188.5 rad/s after one tick. With [angular subdivision](PHYSICS.md#fast-rotation-in-rapier), eight configured substeps now run 24 solver intervals. We measured 439.9997 rad/s and a wrapped angle of 2.09317 rad, compared with 440 rad/s and 2.10030 rad analytically. Native retained 440 rad/s and matched the wrapped angle to five decimals. These are results for one centered rotor. [Regression tests](../tests/rapier-angular.test.ts) also check a spherical rotor and startup from rest.

## Reproduce motor work

Run `node --import tsx benchmarks/physics/motors.mjs`. The [benchmark](../benchmarks/physics/motors.mjs) replays the saved Dial Catch input through the studio in a temporary workspace. All four native runs won at tick 170. The energy residual is the mechanical change left after subtracting measured inputs and work.

| Substeps per tick | Net motor work (mJ) | Final residual (nJ) | Largest single increase (nJ) |
| ---: | ---: | ---: | ---: |
| 1 | 0.983363 | 11.08 | 32.97 |
| 2 | 0.983363 | 11.03 | 17.56 |
| 4 | 0.983363 | 11.13 | 9.04 |
| 8 | 0.992859 | 5.06 | 2.33 |

The largest single increase shrank at each refinement. The eight-substep run also changed net work by about 1% relative to the two-substep run. A small residual alone cannot establish trajectory convergence. CI checks the win, sample counts, positive work from both motors, a peak cumulative gain below 50 nJ and an absolute final residual below 20 nJ for this fixture.

Use the [generated trajectory sweep](../verification/README.md#generated-trajectory-sweep) to compare solver settings across seeded scenes and replay an individual accuracy miss through the agent CLI.
