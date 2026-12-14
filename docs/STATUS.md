# Agentic3D 0.2 · 2026-12-14

The studio, native renderers, model exchange, animation, two physics backends and standalone game runtime are integrated. All run locally. The [objective](GOAL.md) includes the physics follow-up.

## Platform evidence

[Contact geometry verification](../verification/README.md#verify-contact-geometry) covers all nine ordered box, sphere and cylinder combinations in the [regression suite](../tests/contact-geometry.test.ts). Offline Lean replay verified both selected contacts in Twin Impact at tick 12. Missing contacts remain unchecked.

[Dynamic compounds](PHYSICS.md#dynamic-compound-mass) share one inertial state on both physics backends. [Checks](../tests/compound.test.ts) compare angular response to closed-form values, track momentum after a child collision and query the rotated assembly before and after reset. Lean checks [compound inertia and spring transfer](../verification/README.md#compound-mass-and-spring-transfer) on both backends. [Twin impact](../verification/README.md#compound-impact-balances) verifies two simultaneous native child contacts, three moving bodies and one group energy balance. Rapier does not export this rigid impulse evidence.

[Sun Arcade](GAME.md#sun-arcade) uses two animated compound obstacles with open passages. Native and Rapier both win at tick 560 using the same planned inputs. The native replay wins in offline Chrome. [Integration tests](../tests/compound.test.ts) cover body filters, part-level queries, trigger coalescing, contact capture and validation of a selected fiber contact with Lean.

[Native continuous collision checks](PHYSICS.md#hidden-rigid-crossings) include translating boxes and cylinders. The engine matched all 832 Z3 hit decisions, including 96 paths for perpendicular cylinder prisms and 64 for tilted boxes against round cylinders. All 327 reported first entries agreed within 10⁻⁷ of the normalized interval. These cases have separated endpoints and constant shape orientations. [Cylinder tests](../tests/cylinder-crossing.test.ts) also check axial spin and tilted posts. [Driven crossings](../tests/driven-crossing.test.ts) exercise a rotating offset sphere, box corner and cylinder against analytic impact times.

[Canal Sprint](GAME.md#canal-sprint) uses the shared raycast wheel controller. Both backends reach the finish on tick 263. The native package wins in offline Chrome. [Reference checks](PHYSICS-COVERAGE.md#reproduce-the-vehicle-checks) cover flat-ground equilibrium, acceleration and the tire force limit.

[Beacon Steps](GAME.md#beacon-steps) uses a walking character on both backends. The same input climbs three steps, jumps the gap and follows a ramp to the beacon. Separate tests cover low ceilings, diagonal wall slides, slope rejection, ground snapping, moving lifts and two walkers meeting.

[Signal Run](GAME.md#signal-run) uses nonblocking rigid sensors, one set of rules and the same input on both backends. The disc reaches the three pads on ticks 36, 109 and 181. The packaged native replay also wins in offline Chrome.

[Shape casts](PHYSICS.md#sweep-a-shape) measure clearance on both backends. Regression tests compare 1,000 oriented box sweeps against independent separating-axis calculations. Rigid bodies still use primitive colliders.

[Dial Catch](GAME.md#dial-catch) uses a hinge and slider. Both packaged games win in offline Chrome. The same input wins at tick 170 on native and 172 on Rapier in headless and studio playback. [Joint tests](../tests/joints.test.ts) also cover fixed and ball mounts, external stops and motor effort. The [pendulum benchmark](PHYSICS-COVERAGE.md#reproduce-the-hinge-check) measures period and amplitude. [Native motor work](PHYSICS-COVERAGE.md#reproduce-motor-work) is measured across four step sizes. [Lean](../verification/README.md#motor-work) checks selected effort bounds and work calculations. [Joint balances](../verification/README.md#joint-impulse-balances) compare reported reactions with momentum reconstructed from motion. Native scene replay reproduced all four solves at Dial Catch tick 60. [Control verification](../verification/README.md#motor-commands-and-travel-stops) checked eight axial decisions across those solves. The [effective inertia check](../verification/README.md#effective-joint-inertia) independently verified all eight local responses from body properties and mount geometry. Version 3 checked [joint geometry](../verification/README.md#joint-geometry) eight times in the same replay. Version 4 also verified all eight [initial placements](../verification/README.md#initial-joint-placement). Compound joint placements now share the volume-weighted center checked by the inertia verifier. The scene evaluation, instantaneous poses and motor targets remain inputs. Rapier motor work remains open.

The [physics coverage checklist](PHYSICS-COVERAGE.md) separates supported workflows from partial features and gaps. Agents can [review a saved impact](../verification/README.md#review-saved-impact-evidence) with additional formulas through CLI, SDK or MCP.

Rigid and fiber formulas provide [exact local diagnostics](../verification/README.md#diagnose-a-failed-formula). Live capture and offline scene replay both identified the same 0.05997 kg·mm/s excess at sample 3 of the contact stress example.

The [contact verifier](../verification/README.md#verify-contact-materials-and-replay-a-scene) checks material curves in Lean and can replay a supplied scene. Three local glancing-impact runs with an exact decimal formula produced matching observation and Lean digests. Replay rejected a changed point index that still satisfied the contact equations. Lean proves [bounds and symmetry](../verification/lean/MaterialBounds.lean) for the exact restitution law and a normal speed bound for accepted loaded contacts. The simulation workflow now pins the observation and Lean source digests for one impact. Cross-platform agreement on this fixture awaits CI.

| Acceptance check | Observed result |
| --- | --- |
| Strict TypeScript and production build | Passed on Node 24.22.1 and Apple silicon. Vite reports a large lazy WebGL bundle. |
| Full test suite with real render, browser and ring CAD checks | 551 passed with two test workers and no skips including physics gameplay and sandbox replay debugging, stills and video. The [native physics tests](../tests/native-physics.test.ts) cover 96 off-center approaches and coupled rolling contacts. The test runner leaves the demo database checksum unchanged. |
| MCP, SDK and CLI | Stdio subprocess discovered the same tools. Verified edits, conflicts, renders, restoring an earlier revision, asset import and export hashes. |
| Browser and packaged desktop | Live orbit, panel inspector, A/B comparison, JSON and mobile sizing verified. Packaged Electron app uses Metal-backed WebGL 2 on M5 Max. Local signature only. |
| [Editable fusion assets](MODELING.md#editable-fusion-assets) | The [compact grip](../benchmarks/fibers/README.md#editable-grip) opened through the CLI with 197 objects and 1,436,320 triangles. The GLB matched the baked scene byte for byte. Verified world-space clearance edits, baking and revision restore. |
| [Sampled subtraction](MODELING.md#cutting-a-recess-or-through-slot) | Verified slot and cavity volumes, overlapping cutters, atomic failure and [100 static grip checks](../benchmarks/fibers/README.md#fitting-the-envelope). |
| [Surface fibers](MODELING.md#surface-fibers) | [Pip](../benchmarks/fibers/README.md) stores 48,400 strands in nine editable layers. Verified geometry against baked output, GLB export, replay visibility and frozen scenes on both physics backends. |
| [Support placement](MODELING.md#check-and-seat-supports) | Verified signed clearances, clipped contact hulls, parent-relative edits and load margins with boxes, a cone and the [stance study](../benchmarks/pip/README.md#stance-study). |
| [Surface gaps](MODELING.md#measure-the-gap-between-surfaces) | The lid fit preview closed a 1.485 mm gap. Rotated test boxes matched analytic distances. See the [original character measurements](../benchmarks/pip/README.md#round-three-geometry-diagnostics). |
| [Agent and render costs](../benchmarks/cost/README.md) | Both round-six reviewers preferred Agentic3D for grip and stance and Blender overall. Agentic3D used 2.44× the total tokens. Shared mesh timings favored Agentic3D on Metal. CPU medians differed by less than 1%. |
| [Automatic exposure](../benchmarks/exposure/README.md) | One trace meters selected visible surfaces. The four subjects finished within two luma levels of target. Two follow-up reviewers preferred the revised Pip portrait overall and Blender for lighting and materials. |
| [Continuous material bands](../benchmarks/sweeps/README.md) | Open and closed GLB sweeps retained every triangle corner and normal. The seven-band STEP study reimported as one valid solid with 5,440 faces. |
| [Compact authoring](COMPOSE.md) | The SDK produced a portable scene and PNG. Closed sweeps passed edge, Euler characteristic and volume checks. |
| [Tile Relay](PHYSICS.md#timed-and-off-center-impulses) | Both solvers reproduced an analytical impulse couple and completed the timed relay. Chrome played the bundled replay offline. |
| [Pip round four](../benchmarks/pip/README.md#round-four) | Two anonymous reviews preferred Agentic3D on face and grip, Blender on stance, composition, lighting and overall. A separate boundary repair closed two 56-edge loops on the shared pedestal asset. |
| [Mesh fusion](MODELING.md#mesh-fusion) | The six Gesture parts formed one closed component with 34,040 triangles. Matched Metal renders and GLB checked. Sixty rotated assemblies passed the outward normal audit. |
| [Variable sweeps](MODELING.md#shape-definitions) | The Gesture example rendered from two angles on Metal. All five digit surfaces meet or intersect the palm. The parts remain separate shells. |
| [Moving loads](MODELING.md#audit-moving-loads) | The carriage missed its margin in 43 of 121 samples. Wider support passed all 121. Native and Rapier replays tracked the player mass. Offline Chrome checked compact review navigation. |
| [Motion audits](MODELING.md#audit-gaps-during-motion) | A sampled 4 mm separation failed even though both endpoints passed. Marble and sandbox player distances matched independently frozen poses. |
| [Metal reflections](BENCHMARK.md#metal-reflection-study) | The brass study and Allegra showed closer CPU and Metal agreement. Both paths passed independent panel integration checks. The [multi-bounce follow-up](BENCHMARK.md#multi-bounce-noise) reduced 16-sample Allegra error 29.6% on CPU and 35.5% on Metal with longer render times. |
| [Progressive sampling](BENCHMARK.md#progressive-sampling) | All 20 paired CPU and Metal trials reduced display error at 32 samples. The [Pip follow-up](../benchmarks/pip/README.md#round-four-sampling-follow-up) at 64 samples reduced error by 28% with a 6% increase in measured tracing time. |
| [Frame preparation](BENCHMARK.md#frame-preparation-and-lighting-search) | On the jade fixture the median for preparing 12 animated frames fell from 2,150 to 183 ms. The 96-frame MP4 and four-channel animated GLB were verified. |
| [Loop subdivision](MODELING.md#loop-subdivision) | Six jade tea service assets expanded from 2,132 to 136,448 triangles. Reopened the GLB and verified the triangle count on each part. JSON keeps the original meshes. |
| [Smooth unions](MODELING.md#smooth-unions) | The 32-stroke sea fan produced 30,212 triangles with no boundary, non-manifold or winding errors and no opposing normals. GLB preserved the triangle count. |
| [Image review](REVISIONS.md#compare-saved-images) | Offline Chrome exercised concealed labels, reveal, wipe, difference and paired images from distinct saved revisions. |
| [Shading checks](ASSETS.md#automatic-shading-checks) | Automatic normal repair reproduced the [Pip follow-up](../benchmarks/pip/README.md#automatic-shading-check-on-the-saved-submission) with zero pixel RMSE on M5 Max. The saved revision stayed unchanged. |
| Lighting | Temporary scored candidates, per-rig radiance reuse, preserved snapshots and visible clipping diagnostics. See [render timings](BENCHMARK.md#frame-preparation-and-repeated-rendering). |
| CAD | Full ring STEP 180 surfaces, 184,450 triangles. Metal-only STL 170,256 triangles. Round-trip tests include analytic solids and faceted geometry. |
| Games | Offline games and deterministic headless replays. [Updraft](SANDBOX.md#timed-lift-in-updraft) scores 3/3 on both solvers and in disconnected Chrome. The full Sunskip course scored 18/18 in Chrome with simulated pointer input. Chrome tests cover input, collisions, retries and winning. |
| Motion | Chrome verified [timeline playback](SHOT.md#reviewing-motion), seeking, animated downloads and revision switches. Static pose round trips cover both solvers. MP4 exports for a keyframed vane, rolling brass sphere and twin marble course. Validated with ffprobe. Animated GLBs passed Khronos validation and third-party readback for simulated attachments, loop rotations, cameras and lights. |

## Sandbox camera inspection

[Harbor Shift](SANDBOX.md#reroute-around-moving-obstacles) reached the buoy at tick 570 on both solvers. The native replay won in offline Chrome and passed all 571 player visibility samples at 480 × 320. Across 32 speed and phase combinations per backend, the pause-only search won none and the rerouting search won all 32 without obstacle contacts in independent replays. This course requires a spatial detour even with unlimited waiting.

[Timed navigation](SANDBOX.md#time-a-route-through-moving-gates) won Tidal Crossing at tick 542 on native and Rapier. The native run paused for 66 and 24 ticks and won offline in Chrome. For each solver, ordinary planning won 2 of 32 speed and phase combinations. Timed navigation won all 32 without obstacle contacts on independent replay. These measurements cover two sliding gates and a flat track.

[Tide Gardens](SANDBOX.md#plan-and-drive-a-route) used a 196.66 mm plan with 12 waypoints and a 5.5 mm clearance radius. Both solvers won at tick 390. The native recording won offline in Chrome. In the [navigation benchmark](../tools/navigation-benchmark.ts) each solver completed 27 of 27 modified courses without obstacle contacts. These tests use a continuous flat deck and static barriers.

[Live ray queries](PHYSICS.md#measure-surfaces-with-rays) drove Prism Lock to victory at tick 342. The resulting recording also won offline in Chrome. Across 36 combinations of player speed and barrier placement per backend, replaying the original controller inputs won 4 times, extending rightward motion to 1,200 ticks won 7 times and measuring the next barrier on each tick won all 36. Native and Rapier had the same win counts. The [benchmark](../tools/prism-benchmark.ts) tests a straight course with a known control scheme.

[Prism Lock](SANDBOX.md#change-collisions-during-play) uses global collision layers on prefab barriers. Both native and Rapier passed the same recorded route at tick 422. No action left the pearl at the first barrier. Holding a single press stopped it at the second. The packaged native game won offline in Chrome with the replay and in a separate run using keyboard inputs. A 95-frame native movie captured both switches.

[Lantern Run](SANDBOX.md#follow-a-moving-object) won on both physics backends with the same recording. In Chrome at 360 × 240, the native run reached score 4 at tick 630. Tracking passed all 631 visibility samples including spawn. Removing only the follow configuration caused 375 failures, including 344 outside the viewport. The packaged HTML replay also won offline. A separate 24 fps movie held the final pose through the remaining recorded inputs.

[Game observation](SANDBOX.md#inspect-the-game-camera) shares the offline WebGL viewport. CLI, SDK and MCP checks covered temporary changes, replay breakpoints, inline PNG return, hidden and occluded parts, framing, mask readback, an interactive offline review and score hold at victory. At 960 × 640 the Orbit Arcade player occupied 1,644 pixels at spawn. The raised center covered 769 of the middle coin base’s 1,810 projected pixels in Chrome on the test Mac. GPU and browser rasterization can vary.

[Replay visibility](SANDBOX.md#check-visibility-across-a-replay) uses one simulation and one WebGL viewport per call. An automated moving screen test found two separate obstructions and matched the first failed mask to a single-tick observation. With a strict 100% threshold, the Orbit Arcade route recorded 26 partially obstructed samples out of 419 in Chrome at 480 × 320. The worst tick was 69, with 419 of 426 player pixels visible. A temporary change from 7 × 7 × 3 to 6 × 6 × 1 mm for the red discs cleared all samples at that size on native and Rapier. Both won, at ticks 418 and 420 respectively. Native also passed at 960 × 640 across two contiguous ranges. Offline playback of the adjusted native game reached a score of three. The repository keeps the original dimensions to reproduce the comparison.

## Sandbox animation

[Orbit Arcade](SANDBOX.md#animated-gameplay-and-lighting) uses shared prefab tracks, moving sensors and studio panels. The recorded controls won on native at tick 418 and Rapier at tick 420. Chrome completed the bundled replay offline with the native backend. Tests compare moving parent and child poses with studio samples and verify the camera and light tracks hold at victory. The rendered H.264 replay decoded to 115 frames at 864 × 576 and 30 fps. The [panel shadow check](SHOT.md#panel-shadows-in-webgl) verified that a moving blue panel shadows the correct side of a sphere while the red fill still lights the floor.

## Rigid contact verification

The [scene certificate](../verification/README.md#check-contacts-from-your-scene) checked the native rolling example at tick three and rejected incompatible supports and a zeroed normal. [Body and group checks](../verification/README.md#body-and-group-balances) accepted moving support work and rejected altered linear momentum, angular momentum, point velocity and group energy.

[Lean certificates](../verification/README.md#lean-impact-certificates) cover 768 measured central impacts, 75 friction and spin cases, nine [coupled chains](../verification/README.md#chains-with-friction), 15 [bent impacts](../verification/README.md#bent-impacts) and six negative controls. The general ideal energy proof applies to isolated one-dimensional impacts with positive masses and exact momentum and target speed. The observed velocities are checked against numerical tolerances.

[Sphere sweeps](PHYSICS.md#hidden-rigid-crossings) caught a previously missed graze between two 1 mm radius spheres with 1.999 mm closest approach. The 120 Hz test reported contact at 2.41006 ms and matched the analytic elastic rebound. [Independent checks](../verification/README.md#first-contact-between-samples) matched 160 swept decisions including 45 entries. Lean checked four linear brackets and a ballistic turnaround. The [scene certificate](../verification/README.md#first-entry-for-a-scene-collision) passed inline and offline for the glancing impact with body and energy checks. Corrupting the entry time or reversing a trajectory while preserving its distance led to rejection. Roll and tumble and Switchback retained their replay hashes.

[Violation breakpoints](PHYSICS.md#stop-on-a-failed-contact-check) stop native simulation and game replay on the same failed contact tick. Frictionless chains of 4, 8, 16, 32, 65, 66, 128, 256 and 512 equal masses matched the analytic response. The [coupled normal solver](PHYSICS.md#coupled-normal-impulses) resolved the 1,000-to-1 mass ratio example. The three-sphere sweep passed 240 cases. The [banded friction solver](PHYSICS-BENCHMARK.md#bent-chain-scaling) passed 144 bent-chain cases including reversed contact order. Opposing moving supports still trigger the expected audit failure.

## Deformable sheets

[Brush](MODELING.md#strand-dynamics) tests two moving points per strand with gravity, moving roots, segment length, reset, preview, GLB, sparse sampling and game replay. Chrome GPU uploads match the replay at tick 24 on both backends. [Pip](../benchmarks/fibers/README.md#strand-dynamics) exercises 48,400 simulated tail strands. The [batched solver](../benchmarks/fibers/README.md#batched-strand-integration) matched the original vertex streams across all 120 ticks for three scenes. Timing depends on CPU load. Opt-in contact separates strands in one layer. [Residual checks](../benchmarks/fibers/README.md#residual-strand-overlap) identify remaining overlap after length correction. Sparse simulation and game replay stopped at tick seven on the same 128-strand brush threshold. [Collision groups](../benchmarks/fibers/README.md#contact-across-moving-layers) separate unequal-width strands across moving layers. On Pip, twelve passes left 1,060 of the 2,960 initial cross-layer overlaps by count at tick one. [Optional swept contact](../benchmarks/fibers/README.md#continuous-strand-contact) caught two strands exchanging sides at fraction 0.35000002 of a tick. Both rigid backends use the same strand solver. Layers accept relative node masses for contact. Lean checks the single impulse work bound and the oracle compares all twelve velocity components across free and driven contacts. Optional [carrier reaction](../benchmarks/fibers/README.md#carrier-reaction) transfers root contact impulses to dynamic bodies. The [attachment solver](PHYSICS.md#swept-fiber-reactions) shares continuous loads across layers. [Load breakpoints](PHYSICS.md#carrier-load-peaks) include pin contact impulses. Both sparse simulation and game replay caught the fine layer reversal at tick 61, substep 2. [Version 4 certificates](../verification/README.md#verify-fiber-reactions-in-your-scene) check the fiber phase of every substep on a selected native box, sphere or cylinder. Tests cover supported weight, transverse free fall, eccentric inertia and a fiber mass six times the carrier mass. The [physics verifier](../verification/README.md) checks exact equations and compares the running solver with independent predictions for strand pairs and central impacts. [Native impact checks](PHYSICS.md#native-impact-checks) report point, body and connected group balances during profiled simulation. All 840 rolling example contacts passed after increasing the iteration limit, and [subsequent optimizations](PHYSICS-BENCHMARK.md#contact-solver-replay-and-timing) reduced stepping time by 34.5% on that scene.

[Catch](PHYSICS.md#cloth-and-rigid-contact) exercises two-way contact on both physics backends. Tests compare loaded, unloaded and filtered cases, moving supports, world pins, contact stops, independent mesh instances, frozen geometry and animated GLB. Native sphere tests include momentum transfer through the interior of a triangle.

[Layers](PHYSICS.md#contact-between-sheets) exercises native sheet contact. Tests cover a falling patch, crossed strips, coincident layers, center of mass, filter restoration, agent breakpoints and triangle clearance on two deforming meshes. The exported GLB has weight tracks for both sheets and passed validation with zero errors or warnings.

[Fold](PHYSICS.md#cloth-self-collision) exercises optional native self-collision within a single mesh. The CLI, studio simulation and sandbox trace stop at tick 10. Shared edges in an unfolded net show no spurious contact. The exported ribbon animation passed GLB validation with zero errors or warnings.

[Sky Chimes](SANDBOX.md#jump-from-a-cloth-surface) runs on both backends in packaged offline WebGL. The GPU position buffer at tick 24 matches the captured replay within 0.00001 local units per component. Chrome and headless replay won on tick 281 for Rapier and 286 for native using their respective recordings. Tests cover a missed landing, a midair jump attempt and releasing the sheet through collision filters.

## Connected rigid bodies

[Resonance](../examples/resonance.json) connects independent copies of the same chime. Both solvers passed shared animation, load and frozen connector checks. Its five-second native movie decoded to 150 frames. The animated GLB passed Khronos validation without errors or warnings.

The [pendulum wave](../examples/pendulum-wave.json) uses seven masses and fourteen elastic cables. Both backends pass motion, load, offset torque, disabling, kinematic and connector placement checks. The five-second native movie has 150 decoded frames. The animated GLB has translation, rotation and scale channels on the cables. Khronos validation reported zero warnings and errors. See [spring parameters and limits](PHYSICS.md#springs-and-elastic-cables).

## Game framework

[Moon Orchard](SANDBOX.md) uses the same scene rules for live play, packaged HTML and agent replay. Chrome completed its keyboard route offline with both native and Rapier physics. Tests also cover contact-gated jumping, disabled bodies, hierarchy transforms, prefab conflicts, swept sensors and one-shot timers. Offline Chrome tests also verify input downloads, malformed file handling, playback and takeover on both solvers. Components and rules are declarative. The runtime supports one local player.

## Portable shots and performance

The [GLB workflow](SHOT.md) carries a standard camera, spotlight proxies and exact studio metadata. Both showcase GLBs passed Khronos validation without messages. [MCP benchmarks](COMPARISON.md) cover cold and persistent exports of repeated parts with geometry checks.

## Physics follow-up

Both backends passed the Switchback course and replay tests. Agent calls can inspect contacts and switch the solver without changing the project. On the 120 Hz free-fall fixture, Rapier peak error fell from 1716.34 mm to 5.11 mm after scale and solver adjustments. The [comparison](PHYSICS-BENCHMARK.md) records accuracy and timing for both. Kinematic boxes and cylinders push dynamic spheres in both solvers. The Tidal Crossing replays verify gate contacts and a timed winning route. Native dynamic spheres and boxes pass the [domino test](PHYSICS.md#domino-example). Five offset boxes remained stacked for five seconds at standard gravity. Both solvers support dynamic cylinders. The [incline benchmark](PHYSICS-BENCHMARK.md#solid-cylinder-on-a-ramp) measures acceleration, slip, replay and timing. [Roll and tumble](PHYSICS.md#rolling-example) demonstrates a wheel with visual attachments hitting stacked boxes.

## Jewelry study

The demo project at revision 3 restores the original scene after a lighting test wrote a temporary baseline to the live database. Tests now set an isolated directory before loading application modules. The complete revision history remains intact. Six native Metal renders were recreated for revision 3. The 1600 × 1200 colorless render at 480 samples took 1.18 seconds including host startup, buffer preparation and PNG encoding in one local run with a cached executable. This is a single observation. See [benchmarks](BENCHMARK.md) for controlled comparisons with independent high-sample references.

## Limits

- The macOS app reviews the shared workspace. CLI, MCP and SDK provide authoring. The app is ad hoc signed for local use.
- The renderer supports dielectric and metal ray paths, area lights, a studio environment, and approximate three-band dispersion. The preview and final render differ. No measured spectral grading or unqualified speed advantage over other applications is claimed.
- The ring is estimated from the reference photograph. CAD surfaces may intersect and have not been fused into a single fabrication-ready solid.
- Movies can combine keyframes and simulated bodies with independent transform ownership. Game scripts use declarative triggers, checkpoints, pickups and doors. Networking, multiplayer, unrestricted scripting and cross-platform desktop installers have not been verified.
- Native build tools are required for a new machine. Tests exercised macOS on Apple silicon. Required dependencies are listed in [setup](../README.md).

## Physics diagnostics

[Contact and motion breakpoints](PHYSICS.md#stop-at-an-impact-or-motion-threshold) share a monitor across standalone simulation and game replay. On the marble fixture, sparse reports matched every-tick reference runs for each backend. Native reported separation one tick before Rapier. These are solver observations at tick resolution. An optional [native impact estimate](PHYSICS.md#native-impact-estimate) located the first marble contact at 0.094712398 seconds and preserved the original tick-end trajectory.

## Sustained forces

Both solvers accept scheduled and live [loads](PHYSICS.md#sustained-forces). Tests cover acceleration and coasting, rotating force couples, balancing gravity on an elastic suspension, disabled bodies and one-run schedule overrides. Updraft uses the general rigid-body API. Drone Park still uses its separate flight model.

## Drone Park

The [flight trainer](DRONES.md) supports replay, local telemetry and weather sweeps. Native batch and WebAssembly replay agreed on the seeded gust fixture. Chrome verified offline cameras, recording download and headless playback. The example flight lasts 1,335 ticks with zero contacts.

Enhanced flight adds compound contacts, wind shear, electrical telemetry and sampled sensors. Fleet replay, trace comparison, hover episodes and Motion Lab have automated checks. Measured flight validation remains open. See [platform checks](PORTABLE.md#platform-checks) for host coverage.

## Revision review

The CLI, SDK and MCP expose read-only field diffs and stale edit review. The browser and desktop Scene drawer compare saved revisions. Chrome exercised pagination, head refresh and camera reset. The packaged macOS app passed the same-project smoke test on Apple M5 Max. With the round-two character fixture and no renders, one local state response was 1,657,455 bytes, the next unchanged conditional response carried zero body bytes and the three-field normals diff used 821 compact JSON bytes. These measurements exclude headers.

## Energy verification

[Mechanical energy monitoring](PHYSICS.md#mechanical-energy) now covers rigid bodies, springs and mass-enabled strands in simulation and replay. The [coasting brush](../benchmarks/fibers/README.md#energy-balance) exposed a persistent-contact gain in the shared strand solver. Resolving closing velocity on the first pass kept all eight runs below 1 nJ of gain per substep. [Mechanical certificates](../verification/README.md#verify-a-mechanical-snapshot) reconstruct the energy components from raw state at a chosen substep on both backends. The 384-node native packet passed CLI verification and a separate offline check. Convergence, driven support work and physical calibration remain open.

[Spring energy certificates](../verification/README.md#verify-spring-energy) passed on both backends in a scene combining dynamic fibers, a rotated mount, a point spring, compression and slack and taut cables. Changing the mount orientation, moving an anchor by 0.05 mm or converting the slack cable to a bilateral spring caused rejection. Separate checks covered the pendulum wave, a 64-link scene and replay of a previously exported version 5 brush observation.

## Stiff spring regression

Two springs at 10⁶ N/m and 10 kg/s damping act along the same axis on a 1 kg body at a separation of 11 mm. Their rest lengths are 10 and 12 mm. At a 10 ms step the old twelve-pass solve produced 78.7 mm/s of unintended speed and 0.622 J of extra energy on both backends. The coupled correction left the body stationary. [Regression tests](../tests/springs.test.ts) also cover reversed link order, load sharing, cable release and 128 parallel links. Lean verified all 64 equations in a dense certificate. Larger simulations can use [spring profiles](PHYSICS.md#inspect-spring-convergence) to locate convergence problems.

## Spring transfer verification

[Version 8 certificates](../verification/README.md#verify-spring-momentum-transfer) check actual backend momentum changes, the solver's velocity prediction and the closing speed of every spring. Both backends passed the pendulum sample at tick 60 and an off-center loaded assembly of spinning box, cylinder and sphere colliders. Regression tests remove each recorded velocity or spin increment, remove applied torque and change damping and speed together while preserving the original spring equation. The new checks rejected those changes. Offline replay also passed on earlier version 5, 6 and 7 files.

## Timestep sensitivity and spring integration

[Refinement](PHYSICS.md#check-timestep-sensitivity) compares rigid, cloth and strand trajectories in the SDK, CLI and MCP. The optional symplectic spring integrator reduced the [ten-cycle oscillator](PHYSICS-BENCHMARK.md#spring-refinement) peak position error at 120 Hz from 1.854 mm to 0.119 mm on both backends. The implicit default remains available for stiff networks. [Version 9](../verification/README.md#symplectic-spring-verification) checks mixed spring laws. Lean rejected an observation with the integrator changed and the version adjusted to match.

Earlier result with independent restoring springs. Running `refinePhysics(evaluate(brushScene(backend)), 144)` with all 1,152 strands produced 5.576 mm of peak joint disagreement between four and eight substeps at tick 81, strand 744 on both backends. With gravity disabled, native peak joint disagreement fell to 0.2085 mm. In a separate native sweep with dt reduced from 1/120 to 1/960 s, retaining the same duration and sampling instants, the median across strands of each joint's peak disagreement fell from 2.207 to 0.468 mm. The maximum remained above 5 mm. The two-node fiber constraints use a separate solver from rigid springs.

## Fiber bending and coupled length projection

The brush example now uses [12 Hz bending](MODELING.md#strand-dynamics). The [refinement sweep](../benchmarks/fibers/README.md#bending-and-timestep-sensitivity) measured 0.292 mm peak disagreement at four versus eight substeps. Existing scenes retain the original material unless they request bending. A horizontal load test on an upright strand checked equilibrium within 0.5% of a small-displacement reference. [Lean](../verification/README.md#fiber-bending) checks the two local solves algebraically and reconstructs stored bending energy from version 10 observations. Calibration against measured materials and trajectory validation through collisions remain open.

[Speed-dependent rebound](PHYSICS.md#speed-dependent-rebound) is available on native rigid bodies. In the [measured hurling ball comparison](../benchmarks/restitution/SOURCE.md), fitting a line reduced held-out RMS coefficient error from 0.08736 to 0.05235. This comparison tests the normal rebound response only.

[Impact calibration](PHYSICS.md#calibrate-a-sphere-impact) fits two effective pair coefficients from planar uniform-sphere trials, then evaluates separate observations through the native contact solver. The checked example is synthetic. Joint friction and spin calibration still requires measured planar trials.

[Contact inertia checks](../verification/README.md#reconstruct-contact-momentum) reconstruct both momenta of native rigid bodies in version 16 certificates. Lean also proves the fixed-pose rotational work identity for the three collider formulas. The oblique sphere tests include sliding and sticking with initial spin.

## Solid contact for fibers

[Custom impact formulas](../verification/README.md#write-an-impact-formula) let agents attach unit-checked equations to a swept fiber impulse on either backend. Version 14 saves the expressions for independent Lean replay. Version 15 extends [formula checks to native rigid contacts](../verification/README.md#check-rigid-impacts-with-formulas) with dimension checks for mass and velocity and independent normal projections at every selected point.

The [physical press](../benchmarks/fibers/README.md#physical-bristle-press) exercises boxes against 1,800 tapered strands. Both backends detected first contact at tick 39. No rendered triangle intersected the inset shoe at any sampled tick end. The smaller replay test uses 120 strands and breaks at tick 40 in simulation and sandbox play. Tests also cover sphere and cylinder interiors, a trapped root and transfer of momentum to dynamic targets. Opt-in continuous detection covers translating and rotating solids. Lean checks the timing of six straight-link crossings and rejects six altered times. Lean also checked 566 entry intervals and 160 misses against recorded body paths, rejecting each altered result. Combining the two supporting planes and tracking interval width resolved all eight previously uncertain searches in the full press. [Version 11 certificates](../verification/README.md#verify-a-moving-fiber-against-a-sphere) check a user-selected link against a sphere in both backends. Tests cover a rotating carrier, oblique translation, broad-phase misses, tampering and inconclusive bounds. [Version 12](../verification/README.md#verify-a-moving-fiber-against-a-box-or-cylinder) adds fixed-orientation boxes and cylinders. Lean verified the press tip entry on link 3353 in substep 2 of tick 39 on each backend and rejected deletion of the entry. [Version 13](../verification/README.md#declare-impact-laws) adds named checks of normal speed, Coulomb friction and local passivity at a swept impact. Both backends support optional solid friction. A 30 mm/s lateral drive with 60 mm/s approach gave tip speeds of 0, 6 and 30 mm/s at coefficients 0, 0.1 and 2 without mass coupling. Turning box and cylinder certificates and checks covering the entire post-contact trajectory remain open.
