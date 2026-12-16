# Agentic3D implementation plan

[Original objective and follow-up](GOAL.md) · [Evidence and limits](STATUS.md)

[Character authoring](CHARACTERS.md) supports static upper bodies, saved arm landmarks, two-link inverse kinematics, mesh skinning and sampled deformation audits. World-space tip targets now follow [moving parent poses](CHARACTERS.md#keep-a-hand-or-ankle-in-place) with a shared Rust solver. Tests transfer a trajectory across three limb proportions. [Skin audits](CHARACTERS.md#check-local-folding-before-export) can now exclude blend widths that produce sampled triangle self-contact. The planted example checks rigged soles with keyed or fixed tip orientation support and estimates the support margin for a prescribed weight shift. The [motion correction command](CHARACTERS.md#correct-a-balance-error-across-a-clip) now fits a minimum constant XY root translation across sampled footprints, rechecks the motion and rejects changed support vertices. Next, handle motions requiring time-varying corrections, then compare motion quality, correction time and agent costs on matched character briefs.

## Runtime migration

Keep heavy computation in Rust for native desktop and WebAssembly builds. Share numerical kernels and compare identical inputs across both bindings. Move engine orchestration into Rust, including tick ownership, collision splitting and simulation state. Keep TypeScript for agent, UI and platform bindings. Rust now handles the shared CCD and motor subdivision schedule, collision interval advancement and split limits, broadphase, sparse normal matrix assembly and solves, coupled friction, joint and contact velocity iterations, capped velocity drives, rigid body integration, isolated rolling pose correction, wheel suspension and tire force preparation, coupled impulse iterations and wheel roll, kinematic paths, continuous pair filtering and translating primitive dispatch, discrete pair traversal and position corrections for primitive, mesh and compound contacts with scalar or speed-dependent restitution, velocity restitution targets and rigid contact friction mixing, primitive contact geometry for all nine ordered box, sphere and cylinder combinations, rotating rim bounds, mesh and terrain indexing, sphere, box and cylinder contacts against meshes, translating mesh sweeps and polygon clearance probes, fixed-orientation box, sphere, cylinder and triangle sweep intervals, two-link integration, mesh deformation, sheet-to-sheet and cloth self-contact response, continuous strand contact passes, shared carrier recoil and coupled point response with friction. Rust also owns [rotating beam and ball sensor searches](PHYSICS-BENCHMARK.md#rotating-beams-and-ball-sensors). Migrate remaining rotating convex sweep control, mesh dispatch, cloth feature search and cloth-to-rigid response, joint projection scheduling and remaining controllers. Keep the fixed motion buffers resident and extend that approach to contact and joint data. Measure the cost of copying per-contact data and reduce it by keeping simulation state in Rust across ticks. Gate changes on replay outcomes, residuals and measured performance. Keep the packaged desktop replay on Linux, Windows and macOS. Measure per-tick IPC overhead and test hardware graphics separately.

Native and WebAssembly builds share Rust mesh clipping, support hulls, signed load margins and minimum horizontal corrections. The [headphone study](../benchmarks/headphones/README.md#floor-contact) records how contact tolerance affects two designs.

## Vehicle and interactive scene progress

The shared Rust wheel solver prepares contacts, predicts motion and reduces body loads. Agent-authored art can be attached with automatic wheel mounts and sag compensation. [Range 72](RANGE.md) exercises a separate SI vehicle controller and a reusable Rust solver for multi-region deformation. Off-center impulse, angular response, simultaneous energy limits and all four chassis faces have regression tests. The contact-based SDK and Range 72 account for translation and spin of moving targets using paired velocity samples. Next compare contact histories across vehicle controllers and quantify errors from full-step sampling in multi-impact cases. Keep visual mesh fidelity and mechanical validation separate. Ringside demonstrates pointer-driven camera depth on another assembly.

## Platform acceptance

1. Validate one versioned project across CLI, MCP, SDK, browser and desktop. Demonstrate atomic conflict handling, restore and an isolated temporary render.
2. Exercise the same modeling API with jewelry, a lamp, a procedural tea set and imported geometry. Share named geometry, test parent transforms and reject invalid references. Verify interchangeable GLB and JSON plus CAD export and content digests.
3. Render the jewelry study with native code, six colors under fixed lighting. Compare CPU and Metal workloads against higher-sample references. Expose light geometry, brightness, diagnostics, variation scoring, and A/B inspection.
4. Exercise fixed-step rigid bodies, deterministic replay, collisions and baked video. Check keyframe interpolation and looping independently. Keep solver state separate from editable scene data. Check [compound mass and angular response](PHYSICS.md#dynamic-compound-mass) on both backends. Verify [combined inertia tensors and spring transfers](../verification/README.md#compound-mass-and-spring-transfer). Check [off-center collision impulses](../verification/README.md#compound-impact-balances) on compound bodies. Verify [recorded contact geometry](../verification/README.md#verify-contact-geometry). Check for missing contacts independently of solver reports using [analytic cylinder sweeps and a sparse scene](../verification/README.md#rotation-bounds). Check [interacting bodies and mixed shapes](../verification/README.md#interacting-rigid-bodies) against independent predictions for collision counts, first times and momentum transfer.
5. Deliver two offline playable levels with input, collision, game rules, retry and deterministic headless testing. Test locally packaged HTML in Chrome and desktop hardware rendering on Apple silicon.

## Physics follow-up

Use simple fixtures with known answers to compare a custom solver and the existing adapter. Measure free fall, supported contacts, rebound and deterministic replay. Explicitly report unsupported shapes. Keep Rapier available. Compare [passive hinge motion](PHYSICS-COVERAGE.md#reproduce-the-hinge-check) on both backends and exercise motors through offline replay. Check [reported motor work and effort limits](../verification/README.md#motor-work). Check [joint impulse balances](../verification/README.md#joint-impulse-balances) against body motion. Verify [travel stops and motor commands](../verification/README.md#motor-commands-and-travel-stops) from final body speeds. Reconstruct [effective joint inertia](../verification/README.md#effective-joint-inertia) from the two endpoints. Check [arms, axes and coordinates](../verification/README.md#joint-geometry) against recorded poses and local mounts. Check [local mounts](../verification/README.md#initial-joint-placement) against initial body placements and scene definitions. Add agent-readable contact and performance diagnostics. Preserve reproducibility of the existing games and studio.

## Longer-term engineering

Measure large-scene costs before replacing the binary triangle format or adding persistent rendering workers. Track cross-platform support with actual device tests. Extend modeling, material, animation and game tools against new projects. Keep machine-verified results separate from aspirations such as matching the breadth of an established editor.

## Continuous evaluation

Reproduce each failure on an unchanged input. Record the baseline, propose a general fix, test it across unrelated scenes, then evaluate a fresh case. Keep failures visible. Use the [renderer check](BENCHMARK.md#check-a-renderer-change) for speed and convergence, [blind comparisons and task counters](../benchmarks/cost/README.md) for authoring, and [physics benchmarks](PHYSICS-BENCHMARK.md) for simulation. Require fresh agent trials to claim lower token use. Do not infer preferences from pixel error.

## Product delivery benchmark

[Revision and delivery](../benchmarks/headphones/README.md#revision-and-delivery) measures a second artist taking over a generator, changing finishes and delivering a scaled asset. Static GLB selection and sizing now use the existing Rust extent kernel. The repeat reduced total tokens for this example, while Blender still used fewer revision tokens and produced a smaller file. Next measure fresh projects with matched delivery constraints and track geometric complexity alongside file size.

[Lossless geometry packing](../benchmarks/headphones/README.md#lossless-geometry-packing) reduced the two measured GLBs by 41.3% and 34.9% with identical geometry and materials. Standalone reviews now load the delivered bytes and report drawn triangles. Rendering cost for dense procedural parts remains a separate optimization target.

[Bounded detail reduction](../benchmarks/headphones/README.md#bounded-detail) now checks closed grids in Rust for native and browser builds. The measured GLBs opened faster with a 0.1 mm displacement limit. Synchronized redraw medians showed no consistent improvement. The follow-up supports open sweeps and material slices with preserved terminal rings and cap geometry. Tests cover diagonal crossings on tapered strips, remapped indices, shared transforms, cap closure and material seams. Crease preservation for general meshes remains future work.


[Adaptive game detail](GAME.md#adaptive-mesh-detail) uses one Rust screen-space check per frame across eligible meshes, with full geometry retained for simulation. A playable Sunskip variant exercises perspective transitions and the sandbox observer reports selected triangle counts. The current implementation retains one alternate level per eligible geometry. A dedicated WASM build cut the adaptive Sunskip package overhead to 43,907 bytes. The [offline trial](../benchmarks/game-detail.json) measured 2.85 ms higher median startup and equal median frame times for adaptive detail alone. Keep this opt-in and measure denser scenes on additional GPUs before changing defaults.

[GPU instancing](GAME.md#gpu-instancing) now groups repeated geometry in all three game modes. Sunskip dropped from 193 to 47 WebGL draws at the sampled frame. The Orbit Arcade observer regression retains individual object masks. Instancing stays optional pending broader measurements of culling and pose updates on dynamic scenes.

[Sandbox render budgets](SANDBOX.md#check-webgl-rendering-work) expose measured scene submissions on captured frames and optional replay samples. The Orbit Arcade example checks a temporary instancing change against visibility and gameplay results. Submission budgets cannot establish GPU time or display rate.

[Contact packet transfer](PHYSICS-BENCHMARK.md#contact-packet-transfer) now uses private Rust-owned WebAssembly buffers for variable contact and joint batches. Normal refinement retains joint state and contact geometry between solver calls. Native and WASM contact output hashes matched the prior host within each binding, and three native game replays matched tick by tick. World state still crosses the host boundary.

[Joint refinement](PHYSICS-BENCHMARK.md#sustained-contact-refinement) runs inside the shared Rust velocity loop. The native and WebAssembly entry points use the same sparse solver. The coupled correction runs between the first 16 and remaining 112 passes. Preserve the joint reactions and payload release tests as these responsibilities move.

[Constraint islands](PHYSICS-BENCHMARK.md#constraint-island-ordering) now use a shared Rust traversal for contact, joint and spring groups. Rust classifies sustained motor candidates and preserves breadth-first order. The host still assigns endpoint IDs and sustained motor flags.

[Animated product delivery](../benchmarks/headphones/README.md#design-through-animated-delivery) now has a three-stage cost baseline and independent playback checks. The [product turntable](SHOT.md#product-turntable) and offline player shipped after measurement. Repeat on unseen designs with multiple revisions, blind quality review and complete retry accounting before drawing a cost conclusion.

[Coupled correction scheduling](PHYSICS-BENCHMARK.md#coupled-correction-schedule) now runs in Rust for native and WebAssembly. The same ordered components feed the coupled solver.

[Coupled motor trials](PHYSICS-BENCHMARK.md#coupled-motor-trials) now run inside Rust on native and WebAssembly, including correction matrix assembly, friction fallback, sustained drive iteration and rejection without publishing state.

[Automatic friction layout](PHYSICS-BENCHMARK.md#automatic-friction-layout) now shares one Rust planner and correction loop across contact-only and joint friction refinements. The later mount migration covers joint geometry and the projected response vectors.

[Normal and spring refinement](PHYSICS-BENCHMARK.md#normal-and-spring-refinement) now runs in shared Rust on native and WebAssembly. The next step moved the spring geometry and prediction into the same kernel.

[Product revision delivery](MODELING.md#deliver-a-product-revision) shares the assembly builder's output path with CLI, MCP and SDK. The [headphone replay](../benchmarks/headphones/README.md#replay-the-revision-as-one-product-delivery) checks a complete static revision and turntable. Measure fresh agents on unseen briefs with common acceptance checks before claiming cost savings.

[Product readback](MODELING.md#read-the-delivered-geometry-checks) checks delivered height, named contacts, material assignments and turntable keys before rendering. Tests alter decoded supports and animation keys, re-encode the GLB and require rejection. The check covers studio product deliveries only.

[Spring assembly](PHYSICS-BENCHMARK.md#spring-assembly) now runs in shared Rust on native and WebAssembly. TypeScript still samples motion targets, passes loads and poses, applies kicks through the backend, updates connector visuals and collects observations.

[Mount geometry](PHYSICS-BENCHMARK.md#mount-geometry) and [joint pose correction](PHYSICS-BENCHMARK.md#joint-pose-correction) now use shared Rust on desktop and WebAssembly for all four native joint types. TypeScript still handles scalar twist readings, motor scheduling, contact weights, projection pass scheduling, some reaction accumulation and backend orchestration. The carriage timing comparison showed mixed results.
