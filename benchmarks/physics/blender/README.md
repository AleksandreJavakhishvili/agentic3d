# Sphere motion against analytical trajectories

This is an optional external comparison. Agentic3D builds, tests, games and projects run without Blender. The benchmark launches Blender in background mode with factory settings in a separate process and uses a temporary directory.

From the studio directory after installing dependencies and building the native solver, run

```sh
BLENDER=/path/to/blender node --import tsx benchmarks/physics/blender/compare.mjs > comparison.json
```

The executable defaults to `blender` on PATH. The [fixtures and reference trajectories](fixtures.mjs) are shared by the [comparison runner](compare.mjs) and [Blender adapter](sample.py). The stored [baseline](baseline.json) used Agentic3D commit 481270f. The [updated results](results.json) include the rolling correction. To reproduce the baseline, copy this benchmark directory into a separate build of that revision.

## Measured peak position error at 120 Hz

Errors in millimetres for the ball center in the XZ plane. Lower is better. Values below 0.000001 mm are shown as <1e−6.

| Case | Agentic3D before | Agentic3D after | Native entry | Rapier | Blender 4.5.3 LTS / Bullet |
| --- | ---: | ---: | ---: | ---: | ---: |
| Free fall | <1e−6 | <1e−6 | <1e−6 | 5.109 | 40.876 |
| Rest | <1e−6 | <1e−6 | <1e−6 | 0.0688 | 0.00000149 |
| Elastic bounce | 28.373 | 28.373 | <1e−6 | 96.990 | 155.01 |
| Rolling sphere | 2.028 | <1e−6 | <1e−6 | 0.580 | 5.034 |

The before and after columns use the native backend with its default contact timing. The additional `nativeEntry` run uses the same solver with [`physics.contactTiming` set to `"entry"`](../../../docs/PHYSICS.md). This mode can split a step at the first impact even if the predicted endpoint overlaps the floor. It then integrates the remaining time with the rebound velocity. This can cost extra work. The bounce stayed below 0.000001 mm peak error at all three rates in this mode. The scene format defaults to Rapier unless the caller selects native.

The run used macOS arm64 and Node 24. Both saved reports include RMS and peak errors at 60, 120 and 240 Hz. Every case ran twice with fresh worlds. Each backend repeated its own sampled positions exactly. Identical replay on one machine does not establish cross-platform determinism.

## Method and limits

Each case starts from rest with a 1 kg, 100 mm radius solid sphere under 9,810 mm/s² gravity. Sample the initial state and one second at one solver step per frame. Blender uses metres, ten solver iterations, zero damping, no deactivation and explicit zero collision margin. Its frame 1 corresponds to time zero. The two studio backends use their default iteration policies, one requested substep and continuous collision detection (CCD) enabled on the ball. Earlier notes incorrectly described CCD as disabled. Equal timestep does not guarantee equal work. The comparison measures trajectory accuracy through the applications. It cannot rank standalone Bullet, real-world accuracy, rendering quality or speed.

- Free fall starts 1,100 mm above the origin without a floor. Height follows 1,100 − gt²/2.
- Rest starts exactly on a horizontal support. The expected center height stays at 100 mm.
- Bounce starts 1,000 mm above contact with both restitution coefficients set to one. Mirror the time around the first impact at √(2,000/g). No second collision occurs within a second. The default native solver resolves this overlap at the step endpoint.
- Rolling starts on a 10° incline with friction one on both surfaces. A homogeneous solid sphere has inertia 2mr²/5. Without slip its acceleration is 5g sin(10°)/7. The reference measures downhill displacement along the plane. [Separate regression tests](../../../tests/native-physics.test.ts) also check the rotation angle on positive and negative slopes.

The initial comparison exposed a missing half-step displacement from sustained friction. The [Rust correction](../../../portable/rigid/src/motion/rolling.rs) integrates the tangential velocity change and spin change over half a timestep. The spherical path requires an isolated stationary box face, an initially closed gap and unconstrained rotation. [Separate sliding checks](../../../tests/rolling-reference.test.ts) exercise the transition to rolling on a stationary plane. It excludes driven supports, coupled impacts and applied torque. Changes in spin axis use an approximate incremental rotation. Finite support edges, irregular surfaces, changing slip directions and multi-contact motion require separate checks.
