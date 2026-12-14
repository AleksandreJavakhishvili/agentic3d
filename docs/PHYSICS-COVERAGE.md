# Physics capability review

This checklist counts workflows an agent can request through Agentic3D's scene format, commands or live world API. It includes both backends and shared engine layers. A dependency's private API does not count. Each row has equal weight for this inventory. The choice of rows favors interactive scenes, asset dynamics and agent verification. It gives no percentage of another library's implementation or physical accuracy.

## Supported workflows (15)

| Workflow | Scope and evidence |
| --- | --- |
| Simulate fixed, driven and free bodies | Fixed timesteps with translation and rotation. [Kinematic tests](../tests/kinematic.test.ts) |
| Collide primitive solids | Boxes, spheres and cylinders. [Cylinder tests](../tests/physics-cylinder.test.ts) |
| Apply forces and impulses | Sustained, scheduled and off-center loads. [Forces](../tests/forces.test.ts) |
| Set friction and rebound | Scalar coefficients on both backends. Native also handles speed-dependent restitution. [Curve tests](../tests/restitution-curve.test.ts) |
| Filter collisions by layer | Change membership and filtering in live worlds. [Layer tests](../tests/collision-layers.test.ts) |
| Detect and inspect contacts | Query pairs and stop at a contact or motion threshold. [Monitoring](../tests/physics-monitor.test.ts) |
| Cast rays | Query primitive surfaces. [Ray tests](../tests/physics-rays.test.ts) |
| Sweep convex probes | Linear casts against all rigid collider types at their sampled poses. [Shape tests](../tests/shape-casts.test.ts) |
| Connect bodies with springs or cables | Compliant connections with mounted endpoints. [Spring tests](../tests/springs.test.ts) |
| Connect rigid bodies | Fixed, ball, hinge and slider constraints via Rapier. [Joint tests](../tests/joints.test.ts) |
| Drive mechanisms | Hinge and slider motors, limits and live target changes via Rapier. [Dial Catch](../examples/dial-catch.json) |
| Replay from initial conditions | Same build, settings and inputs. [Replay tests](../tests/physics.test.ts) |
| Simulate cloth | Pinned sheets with rigid contact. [Cloth tests](../tests/cloth.test.ts) |
| Simulate flexible fibers | Strand motion, friction and reaction. [Impulse tests](../tests/strand-friction.test.ts) |
| Verify recorded impacts | Exact comparisons, diagnostics and Lean checks for native rigid contacts and selected fiber impacts. [Certificate tests](../tests/contact-certificate.test.ts) |

## Partial workflows (2)

| Workflow | Boundary |
| --- | --- |
| Detect collisions between timesteps | Native solves [hidden sphere crossings](PHYSICS.md#hidden-sphere-crossings) under specific conditions. Other rigid shapes rely on bounded subdivisions. |
| Detect nonblocking trigger volumes | [Game sensors](../src/game/session.ts) check a watched actor against a radius, including crossings. General rigid collider sensors are unavailable. |

## Missing workflows (3)

The [scene and world interfaces](../src/physics.ts) do not expose the following operations.

1. Attach capsule, convex hull, compound, triangle mesh or terrain colliders to a rigid body. Render meshes and cloth triangles serve other purposes.
2. Drive a reusable character controller with stairs, slopes and ground snapping.
3. Configure a general wheeled vehicle with tires, steering and suspension.

## How to interpret the result

Joint support currently depends on Rapier. It does not establish robot dynamics accuracy or actuator calibration. For a bouncing or rolling product, collider fit, material evidence and accuracy at the intended timestep matter more. Fluid simulation, GPU training environments and domain-specific flight models are outside this checklist.

Use the [physics benchmark](PHYSICS-BENCHMARK.md) separately for speed and error. The 512-body tests measure step time and repeatability. Matching final hashes across repetitions of a backend says nothing about agreement between backends or physical validity.

## Reproduce the shape query comparison

Run `node --import tsx benchmarks/physics/casts.mjs` after `npm ci`. This compares the shared Agentic3D query directly with Rapier's WebAssembly shape cast. Switching the scene backend alone would exercise the same query twice.

The fixed seed generates 30,000 straight paths for each of six probe and target combinations. For disagreements, a separate check projects both shapes onto directions perpendicular to travel. Any positive gap proves separation throughout the path. The script flags unresolved hit decisions and reports distance differences for shared hits. In the local run, 16 of 180,000 decisions differed. All 16 were separated and Agentic3D returned a miss. Distances differed by up to 0.231 mm on shared hits. Those differences need their own reference solution. This experiment covers two target orientations, one travel direction and a limited range of sizes.
