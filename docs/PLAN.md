# Agentic3D implementation plan

[Original objective and follow-up](GOAL.md) · [Evidence and limits](STATUS.md)

## Runtime migration

Keep heavy computation in Rust for native desktop and WebAssembly builds. Share numerical kernels and compare identical inputs across both bindings. Move engine orchestration into Rust, including tick ownership, collision splitting and simulation state. Keep TypeScript for agent, UI and platform bindings. Rust now handles the shared CCD and motor subdivision schedule, broadphase, sparse normal solves, coupled friction, joint and contact velocity iterations, capped velocity drives, rigid body integration, kinematic paths, continuous pair filtering and translating primitive dispatch, oriented box and sphere contacts, fixed-orientation box, sphere, cylinder and triangle sweep intervals, two-link integration, mesh deformation, continuous strand contact passes, shared carrier recoil and coupled point response with friction. Migrate rotating sweeps, discrete mesh and cylinder contacts, discrete collision dispatch, pose projection and remaining controllers. Keep the fixed motion buffers resident and extend that approach to contact and joint data. Measure the cost of copying per-contact data and reduce it by keeping simulation state in Rust across ticks. Gate changes on replay outcomes, residuals and measured performance. Extend the macOS desktop replay checks to Linux and Windows and measure per-tick IPC overhead.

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
