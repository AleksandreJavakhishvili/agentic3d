# Physics comparison benchmark

For an external solver comparison, see [sphere motion in Agentic3D, Rapier and Blender/Bullet](../benchmarks/physics/blender/README.md). The separate benchmark starts each fixture from rest, uses metre conversion for Blender and samples one second at three rates.

Run from `studio/`. The default runs both backends and prints one JSON document to stdout.

```sh
npm run -s physics:bench
npm run -s physics:bench -- --backend rapier --repeats 21
npm run -s physics:bench -- --backend native
```

[The benchmark](../tools/physics-benchmark.ts) clones [the marble example](../examples/physics.json) in memory, sets `physics.backend`, calls `evaluate(scene)` and runs `simulate(frame, steps, stride)` at 120 Hz. It never opens a project store. A backend error or replay mismatch sets a nonzero exit status. The other requested backend still runs. Accuracy and timing are measurements without pass thresholds.

## Measured results

One local run on Apple M5 Max, macOS arm64, Node v24.22.1, with `agentic3d-rigid-v2` and `rapier3d-compat` 0.21.0. Values are rounded. Both solvers were measured through the studio adapters.

| Measurement                                     |    Native |   Rapier |
| ----------------------------------------------- | --------: | -------: |
| Free fall signed height error at 100 ms (mm)    | +8.88e-15 |   −0.511 |
| Free fall peak absolute error over 1 s (mm)     |  1.00e-11 |    5.109 |
| Mean vertical velocity in last 100 ms (mm/s)    |  −9319.50 | −9324.61 |
| Outgoing rebound velocity (mm/s)                |   250.000 | 249.9997 |
| Peak absolute rebound height error (mm)         |  4.26e-14 |    5.539 |
| Deepest sampled penetration during rebound (mm) |         0 |    1.833 |
| Peak absolute resting drift over 5 s (mm)       |  8.88e-16 |   0.0690 |
| Final resting drift (mm)                        |         0 |  −0.0690 |
| Two full replays identical                      |       yes |      yes |
| Median time for 240 steps (ms)                  |     0.827 |    2.034 |
| Median amortized cost (µs/step)                 |     3.446 |    8.474 |

### Solid cylinder on a ramp

The benchmark also runs a horizontal cylinder of radius 100 mm and length 300 mm down a 10° plane for two seconds at 120 Hz. Both surfaces have friction 0.8, above the no-slip minimum tan(10°)/3. Starting from rest, the ideal downhill acceleration is 2g sin(10°)/3. The expected distance is 2,271.318 mm. Slip is the difference between center travel and radius times unwrapped angular displacement.

| Measurement | Native | Rapier |
| --- | ---: | ---: |
| Acceleration from final distance (mm/s²) | 1135.659 | 1133.203 |
| Maximum distance error (mm) | < 1e-9 | 4.911 |
| Maximum accumulated slip (mm) | < 1e-9 | 5.420 |
| Two full replays identical | yes | yes |
| Median time for 240 steps (ms) | 2.755 | 3.198 |
| Median amortized cost (µs/step) | 11.480 | 13.326 |

Native uses a midpoint correction for friction on an isolated cylinder already in continuous line contact with a stationary box face. This ideal case has constant acceleration. Results do not predict performance on impacts, skew cylinders or uneven terrain. The reported times include simulation setup and cleanup, with three warmups and 11 measured runs per backend.

## Reading the measurements

**Free fall.** Only the marble participates. From rest at 50 mm, the exact center height is `50 − 9810 t² / 2` mm for time in seconds. Signed errors use measured minus exact. At length unit 10 the adapter previously reached about 4000 mm/s and finished at −3138.66 mm. With length unit 100, explicit 0.01 mm contact tolerance, 0.02 mm prediction distance and eight solver iterations, it finished at −4860.11 mm versus the exact −4855 mm. This fixture checks one second of fall. Faster scenes need their own calibration.

**Elastic rebound.** The 6 mm radius marble travels straight down at 250 mm/s in zero gravity toward the fixed tray. Both restitution values are 1. The exact center height is `6 + 250 |t − 0.176|` mm. Impact falls between steps 21 and 22. The benchmark checks all 60 steps and estimates outgoing speed from the height change between steps 40 and 60. Dividing by 250 gives measured restitution. The native solver reflects the remaining normal travel after contact. That correction is exact for this planar, constant-speed test. Oblique, accelerating and multi-body contacts can have larger errors. Sampling once per step can miss penetration between samples.

**Resting contact.** The center starts at 6 mm, tangent to the tray, with zero velocity and restitution under −9810 mm/s² gravity. Each of 600 steps is compared with that original height. Negative drift indicates sinking into the tray.

**Replay and timing.** The original three bodies retain their example velocities and contact settings. Replay compares two fresh worlds from the same evaluated input, including every transform at steps 0 through 240. This checks repeatability within one process and build. It gives no cross-platform guarantee.

Timing uses three warmups followed by 11 timed calls by default. Each call samples only the initial and final transforms. The reported cost divides median wall time by 240 and includes preparation, world creation, sampling and cleanup. Scene evaluation and initial module loading occur outside the timer. Inspect `samplesMs` for runtime variation.

These small scenes exercise a single moving object at a time. They establish neither general solver equivalence nor performance on stacks, many-body collisions, joints or other collider shapes.

## Scaling to 512 bodies

Run `npm run -s physics:scale`. The harness times 120 world steps per trial, skips two warmups and reports the median of seven runs in microseconds per step. It checks the final transform hash across repeats outside the timer. All 24 hashes matched between the [baseline at b2edc31](results/scale-direct.json) and [updated run](results/scale-sweep.json) within each backend on Apple M5 Max, Node 24.22.1.

| 512 total bodies | Native before | Native after | Rapier after |
|---|---:|---:|---:|
| Separated spheres | 656.7 | 99.9 | 118.9 |
| Opposing pairs | 755.3 | 100.6 | 102.7 |
| 511 spheres on a deck | 2437.8 | 1078.4 | 314.9 |

Small scenes still use direct iteration. At 16 bodies native timings rose by 0.2–0.4 µs in these runs. Rapier remains substantially faster on resting contacts. Small differences may reflect run variation. These fixtures exercise spheres, with one fixed box in the resting case. They do not predict general game performance or measure simulation accuracy.

## Contact solver replay and timing

Run the same [harness](../tools/contact-benchmark.ts) on two source revisions under the same Node runtime. Copy the harness into the older checkout if necessary. Store the first output outside the checkout.

```sh
node --import tsx tools/contact-benchmark.ts > /tmp/contact-baseline.jsonl
# Run from the second checkout
node --import tsx tools/contact-benchmark.ts --compare /tmp/contact-baseline.jsonl
```

Each scene runs 120 native ticks. The harness verifies that audited and ordinary frames agree. It hashes every frame including transforms, dynamic body motion and contact pairs. Comparison fails on a changed hash, a changed audit summary, missing coverage or any failed impact check. Timing uses seven new worlds after three warmups, excludes setup and snapshots, and reports median milliseconds with the audit off. SHA-256 equality is expected for this optimization on the same platform. Other solver revisions or different floating-point runtimes may legitimately change the replay.

Three alternating baseline and optimized runs on Apple silicon using Node 24.22.1 produced these medians of run medians. Both scenes retained identical replay hashes and contact audit summaries in all comparisons. Times depend on machine load.

| 120 native ticks | Baseline `e8635b2` | Paired friction updates and box separation shortcut | Time reduction |
| --- | ---: | ---: | ---: |
| Roll and tumble | 118.57 ms | 77.70 ms | 34.5% |
| Switchback | 1.190 ms | 0.831 ms | 30.2% |

### Sparse contact scaling

Run from studio, using a fresh process for each size.

```sh
for n in 65 66 128 256 512; do node --import tsx tools/contact-scale.ts "$n"; done
```

The [chain](../examples/impact-chain.ts) has N equal spheres and N − 1 simultaneous frictionless contacts. A 120 mm/s strike with unit restitution predicts 240/N mm/s for each follower and 240/N − 120 mm/s for the striker. The previous direct solver at 298f43d stopped at 64 contacts. The table compares the largest absolute axial velocity error across bodies, in mm/s.

| Spheres | Previous error | Sparse error | Factor entries | Median impact ms | Peak process KiB |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 65 | unrecorded | 1.15e-13 | 127 | 0.570 | 143152 |
| 66 | 0.612 | 1.18e-13 | 129 | 0.605 | 139904 |
| 128 | 3.858 | 2.27e-13 | 253 | 1.023 | 143200 |
| 256 | 7.069 | 1.14e-13 | 509 | 1.832 | 162192 |
| 512 | 10.578 | 3.98e-13 | 1021 | 4.143 | 243456 |

Local Apple silicon run with Node 24.22.1. The [harness](../tools/contact-scale.ts) creates ten worlds, audits the first and checks every velocity in all ten. Timing covers step three only and reports the median of the last seven worlds. All audited sparse runs passed. Factor entries count stored coefficients including the diagonal. Peak RSS includes Node, TypeScript tooling, scene data and all other process memory. These measurements describe one chain family. Branched or dense contacts can require much more fill.

### Bent chain scaling

Run from studio in fresh processes after the test suite finishes.

```sh
for n in 25 26 64 128 256 512; do node --import tsx tools/contact-scale.ts "$n" --bend; done
```

The striker travels at 120 mm/s along X. The remaining centers follow the unit direction (0.96, 0.28, 0) beyond the first contact. Friction is 0.5 and initial spin is zero. This bend couples normal and tangential impulses. At 258361b the 25-sphere case passed. The 26-sphere case had 23 normal speed and 13 friction work failures. At 512 spheres those counts were 74 and 13.

The banded solver passed all audited sizes with no iteration limit hits. The error column measures the largest discrepancy in the first normal opening speed or the projected speed difference between adjacent followers. Matrix slots count allocated 64-bit scalars across the response matrix and Newton Jacobian, including reserved pivot space. The peak process measurement includes the full test harness.

| Spheres | Matrix slots | Median impact ms | Peak process KiB | Max error mm/s |
| ---: | ---: | ---: | ---: | ---: |
| 25 | 1782 | 0.474 | 115328 | 3.02e-14 |
| 26 | 1857 | 0.466 | 117184 | 4.90e-14 |
| 64 | 4707 | 0.979 | 126464 | 5.61e-14 |
| 128 | 9507 | 1.664 | 127360 | 5.51e-14 |
| 256 | 19107 | 3.445 | 169152 | 1.42e-14 |
| 512 | 38307 | 6.699 | 242448 | 8.88e-16 |

Local Apple silicon run with Node 24.22.1. As in the straight chain test, each timing covers step three only and reports the median of the last seven of ten worlds. This chain has half-bandwidth five. Dense or highly branched groups can exceed the [work budget](PHYSICS.md#coupled-friction-and-rotation).

## Spring refinement

[Undamped oscillator](../examples/oscillator.json) uses a one-kilogram bob released from rest at 8 mm, equilibrium height 10 mm and stiffness 100 N/m. With gravity disabled, the reference height is 10 − 2 cos(10 t) mm, where t is seconds. The regression compares every tick against that solution for 754 ticks at 120 Hz, approximately ten cycles. It also cross-checks the refinement command against separate simulations.

```sh
node --import tsx --test --test-name-pattern='oscillator refinement' tests/springs.test.ts
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/oscillator.json
npm run -s x refine_physics '{"steps":754}'
npm run -s x simulate '{"steps":754,"stride":754,"certificate":{"tick":754,"mechanical":true,"check":true}}'
```

The last command requires the [Lean setup](../verification/README.md). Peak absolute height error in mm on one local run follows.

| Backend and spring integrator | 1 substep | 2 | 4 | 8 |
| --- | ---: | ---: | ---: | ---: |
| Native implicit | 1.85429 | 1.45955 | 0.96049 | 0.55818 |
| Native symplectic | 0.11888 | 0.05054 | 0.02305 | 0.01097 |
| Rapier implicit | 1.85429 | 1.45957 | 0.96042 | 0.55812 |
| Rapier symplectic | 0.11890 | 0.05052 | 0.02302 | 0.01114 |

The [refinement command](PHYSICS.md#check-timestep-sensitivity) measures differences between adjacent resolutions. For native symplectic integration these were 0.06834, 0.02749 and 0.01208 mm. Only the analytical reference gives the errors in the table. These results cover an isolated resolved oscillator. Stiff networks may require implicit integration.

## Motor response

For a [changing-load check](PHYSICS.md#check-a-slider-under-changing-loads), compare the same carriage at 120 Hz with a force cutoff and impulse on the next tick.

Run `npm run -s physics:bench -- --repeats 21` and read `results.native.motorResponse` and `results.rapier.motorResponse`. This additional fixture uses [Return Trip](../examples/return-trip.json) at 30 Hz with one configured substep, no game actions and 60 ticks. The slider stays inside its travel limits. The reference is [unloaded exponential velocity response](PHYSICS.md#resolve-fast-native-motors). Peak error covers the travel at every tick endpoint. Replay compares two complete runs. Timings use only the start and end frames, include world construction and exclude the separate profiling run.

The original run at commit `336a7f5` on Apple M5 Max, macOS arm64, Node v24.22.1 used three warmups and 21 timed repeats per row. Every row replayed identically on this machine.

| Mode | Motor step limit | Settle speed (mm/s) | Native intervals | Peak error (mm) | Median for 60 ticks (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native baseline | — | — | 119 | 0.888889 | 1.689 |
| Native refined | 0.1 | — | 1,200 | 0.053333 | 14.748 |
| Native adaptive | 0.1 | 0.01 | 210 | 0.053368 | 2.853 |
| Native precise | 0.025 | 0.01 | 510 | 0.013360 | 6.426 |
| Rapier baseline | — | — | — | 0.017298 | 0.533 |

At a fixed 0.1 step limit, settling cut median runtime by about 81% with a 0.000035 mm increase in peak error. The tighter native setting reduced peak error below Rapier's for this fixture. Rapier remained about 12 times faster than that setting. This comparison covers a single unloaded slider. Timing and accuracy can change with external forces, contacts, or multiple coupled motors.

### Joint equation reuse

The [native solver](../src/physics/native-joints.ts) now retains one ordinary constraint block per joint while both poses match. To measure bundled JavaScript separately from TypeScript execution, run this in each checkout with its dependencies installed.

```sh
(
  out=$(mktemp -d "$PWD/.local/motor.XXXXXXXX")
  node_modules/.bin/esbuild tools/physics-benchmark.ts --bundle --platform=node --format=esm --packages=external --outfile="$out/bench.mjs"
  node "$out/bench.mjs" --repeats 31
)
```

Paired measurements on the same Apple M5 Max with Node v24.22.1. Each entry is the median in milliseconds for 60 ticks across 31 runs. Both versions used the same dependencies. The before column uses commit `336a7f5`.

| Mode | TypeScript before | TypeScript after | Bundled before | Bundled after |
| --- | ---: | ---: | ---: | ---: |
| Native baseline | 1.783 | 0.822 | 0.538 | 0.349 |
| Native refined | 15.112 | 6.479 | 3.599 | 1.953 |
| Native adaptive | 2.881 | 1.162 | 0.716 | 0.363 |
| Native precise | 6.603 | 2.832 | 1.662 | 0.808 |

Peak travel errors stayed identical to the original measurements. Bundled Rapier took 0.496 and 0.503 ms respectively. Native adaptive ran faster on this slider with higher error. Native precise retained lower error at higher cost. The benchmark does not time certificate generation or desktop rendering. [Slider](../tests/motor-resolution.test.ts) and [rotating mount](../tests/joint-audit.test.ts) tests compare audited and ordinary motion through target changes.

### Predicted travel

The `predicted` row enables [velocity motor travel prediction](PHYSICS.md#predict-velocity-motor-travel) with the same 0.1 step limit and 0.01 mm/s settling tolerance as `adaptive`. Run the bundled benchmark above three times. The table reports the median of all 93 timings for each mode on Apple M5 Max, macOS arm64, Node v24.22.1. Each process evaluates the native modes first in the order shown, then Rapier. Every replay matched within its own mode. Travel and speed errors are the largest absolute deviations from the exponential reference at the 60 tick endpoints and the initial state of this 30 Hz test.

| Mode | Peak travel error (mm) | Peak speed error (mm/s) | Median for 60 ticks (ms) |
| --- | ---: | ---: | ---: |
| Native baseline | 0.888889 | 6.33594 | 0.393 |
| Native refined | 0.053333 | 0.42587 | 2.016 |
| Native adaptive | 0.053368 | 0.42587 | 0.371 |
| Native precise | 0.013360 | 0.10782 | 0.854 |
| Native predicted | 0.007098 | 0.42587 | 0.448 |
| Rapier baseline | 0.017298 | 1.03798 | 0.545 |

Here the predictor reduced travel lag at unchanged axial speed and motor work compared with adaptive integration. The precise setting retained the smallest speed error. All comparisons are specific to the unloaded slider and these adapters. The benchmark excludes rendering, certificate checks and gameplay. Compare on representative workloads before choosing a backend.

### Opposing load

Read `results.native.loadedMotorResponse` and `results.rapier.loadedMotorResponse` in the same benchmark. The slider starts at the lower travel limit. A constant −1.2 N axial force acts on the 1 kg carriage over all 60 ticks. With damping 60/s and target speed 32 mm/s, the reference terminal speed is 32 − 1200/60 = 12 mm/s. The analytical trajectory leaves the stop immediately. Compare speed with 12(1 − exp(−60t)) and travel with 12(t − (1 − exp(−60t))/60).

| Mode | Peak travel error (mm) | Peak speed error (mm/s) | Median for 60 ticks (ms) |
| --- | ---: | ---: | ---: |
| Native baseline | 13.308333 | 1.12402 | 0.467 |
| Native refined | 2.001667 | 0.02326 | 1.982 |
| Native predicted, fixed | 0.002662 | 0.15970 | 2.125 |
| Native predicted, adaptive | 0.002662 | 0.15970 | 0.569 |
| Rapier baseline | 0.006480 | 0.38924 | 0.598 |

The figures use the same three-process bundled procedure as above, with 93 timed runs per mode. All replays matched. Compare `predictedFixed` and `predicted` to isolate the effect of settling. Both use a motor step limit of 0.1. With a 0.01 mm/s tolerance, the drive relaxed on 56 of 60 ticks, reducing intervals from 1,200 to 304. The median run was 3.7 times faster with unchanged peak errors on this trajectory.

Adaptive prediction had smaller peak errors than Rapier here. The timing lead varied across processes. Native medians were 0.573, 0.567 and 0.567 ms against Rapier’s 0.631, 0.536 and 0.604 ms. Treat these runtimes as comparable.

The refined mode's low speed error coexists with considerable travel drift. The native baseline and refined modes retain the old preparation and drift rules. Inspect both errors when comparing methods.

The [separate reversal tests](../tests/motor-resolution.test.ts) move the stops clear of the starting pose, reverse the command after one second and release the external force after two seconds. The [balanced hold](../verification/README.md#motor-work) checks a stationary drive with a different opposing load.

### Exponential drive

Compare `exponential` under `results.native.motorResponse` and `results.native.loadedMotorResponse` with the adaptive `predicted` and Rapier `baseline` rows. The [exponential drive](PHYSICS.md#integrate-velocity-drives-under-constant-load) runs without motor refinement. CCD still subdivides motion. The same three-process procedure yielded these pooled medians over 93 runs per row on an Apple M5 Max with Node 24.22.1. Every replay matched.

| Load | Mode | Native intervals | Peak travel error (mm) | Peak speed error (mm/s) | Median for 60 ticks (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| 0 N | Native predicted | 210 | 0.007098 | 0.42587 | 0.446 |
| 0 N | Native exponential | 119 | 2.14e-14 | 0 | 0.358 |
| 0 N | Rapier | — | 0.017298 | 1.03798 | 0.536 |
| −1.2 N | Native predicted | 304 | 0.002662 | 0.15970 | 0.567 |
| −1.2 N | Native exponential | 240 | 2.39e-13 | 3.56e-15 | 0.472 |
| −1.2 N | Rapier | — | 0.006480 | 0.38924 | 0.589 |

The exponential drive had the lowest median in all three processes for each load. This fixture has constant axial acceleration from the load, fixed effective mass, no impacts and no active travel stop after startup. The reference uses the same differential equation. Near-roundoff error measures agreement with that model at tick boundaries. Complex contact scenes require separate accuracy and timing checks.

### Guided payload

Run `TEST_LEAN=1 node --import tsx --test tests/exponential-joint.test.ts` using the [Guided Payload scene](../examples/guided-payload.json). A 1 kg carriage pushes a guided 2 kg sphere along X from rest with zero restitution. The 32 mm/s drive has damping 60/s. The first tick lasts 1/120 s. For sustained contact the ideal combined mass reduces the acceleration to one third, giving a speed of 32 × (1 − exp(−20/120)) mm/s.

| Substeps | Exponential error (mm/s) | Sustained error (mm/s) |
| ---: | ---: | ---: |
| 1 | 0.776828 | 0.020736 |
| 2 | 0.383222 | 0.005215 |
| 4 | 0.189965 | 0.001306 |
| 8 | 0.094531 | 0.000327 |

The exponential mode applies the contact impulse as a change to the motor's starting speed. At one step, with q = exp(−60/120), the motor sees starting speed −2v and yields v = 32(1 − q) − 2qv. The measured common speed matches this fixed point within 10⁻⁹ mm/s. The difference from the continuous reference shrinks with refinement. A verified [joint packet](../verification/README.md#verify-exponential-joint-controls) checks the discrete equations. Use a separate convergence test to choose a timestep.

The [sustained mode](PHYSICS.md#drive-a-body-against-a-sustained-contact) instead integrates the reaction as a load over h = 1/120 s. Its fixed point is v = (1 − q) × (32 − 2v/(60h)). The test also varies the payload mass from 0.25 to 4 kg with opposing and assisting forces, checks an off-center contact on a hinge and verifies that a reversing carriage releases its payload.

Over 60 ticks with one substep, the peak speed error falls from 1.88585 to 0.05417 mm/s. Peak carriage travel error falls from 0.20660 to 0.02051 mm. These measurements compare two modes at the same step count. The sustained mode also performs contact projections during velocity iterations, so the accuracy gain does not establish a runtime improvement.

### Payload chain

Run `npm run -s physics:bench -- --backend native` and inspect `results.native.payloadChain`. The [generator](../examples/payload-chain.ts) lines up 32 guided spheres of 2 kg each against a 1 kg carriage. Each sphere begins just touching its neighbor. The motor targets 32 mm/s with damping 60/s. A −0.6 N force acts on the carriage at ticks 3–6. The continuous reference assumes sustained contact and total mass 65 kg. For each tick of length h, update speed by multiplying the difference from terminal speed by 1 − exp(−60h/65). Terminal speed is 22 mm/s under load and 32 mm/s otherwise.

The same nine-tick fixture ran at 120 Hz on the previous engine and the updated solver. Both replayed identically within their own version. The spreads compare the largest and smallest readings across all slider guides at each tick.

| Measurement | Commit `1ff552e` | Sparse refinement |
| --- | ---: | ---: |
| Peak speed error against the continuous reference (mm/s) | 0.706072 | 0.000560 |
| Peak speed spread (mm/s) | 0.501342 | 4.44 × 10⁻¹² |
| Peak travel spread (mm) | 0.021749 | 4.27 × 10⁻¹⁴ |
| Velocity passes | 1,152 | 234 |
| Velocity limit hits | 9 | 0 |
| Median for nine ticks (ms) | 17.375 | 5.151 |

The same benchmark code was bundled separately with each engine on an Apple M5 Max with Node 24.22.1. Three processes per version each ran three warmups and 31 timed simulations, alternating the version order between pairs. The pooled median was about 3.37 times faster for this fixture. The previous process medians ranged from 17.18 to 17.56 ms and the updated medians from 5.10 to 5.22 ms.

The updated run also made 108 normal block corrections. The largest factor had 63 scalar entries. Pass counts omit factorization cost. The [regression tests](../tests/payload-chain.test.ts) independently check the discrete response, impulse balance and release. They compare payload speeds and displacements with the carriage, including a run with reversed input order. Lean checks the recorded joint equations at ticks 3 and 10 for four payloads. These checks assume the reported contacts and do not establish contact completeness.

## Loaded rotor and inactive limits

Run `node --import tsx benchmarks/physics/rotor.mjs` from `studio/`. The [benchmark](../benchmarks/physics/rotor.mjs) prints 24 JSON lines for two backends, three payload masses and 1, 2, 4 or 8 substeps. Each line compares two runs of 120 ticks. The second adds stops at ±2 rad, outside the expected trajectory. The native check requires identical speed and angle samples at every tick. `idleLimitDeltaRadS` reports the largest speed change across the two runs.

Each weight has mass *m* kg. Multiplying the polar inertia (114.5 + 300*m* kg mm²) by 2 rad/s² sets the torque cap. The motor stays saturated during the one-second test, so the reference speed is 2*t* and angle is *t*². The script reports maximum absolute errors and maximum joint gap for the unrestricted run. The primary measurements use the example's default motor settings without braking or travel prediction. Each native row includes a third run under `exponential` with the optional predictor enabled and no stops.

Measured locally at four substeps per tick, rounded to three significant digits.

| kg per weight | Native speed error (rad/s) | Rapier speed error (rad/s) | Native angle error (rad) | Rapier angle error (rad) | Native exponential speed error (rad/s) | Native exponential angle error (rad) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 3.49e-11 | 6.72e-5 | 0.00208 | 0.000289 | 6.03e-10 | 1.01e-6 |
| 5 | 1.05e-9 | 6.77e-5 | 0.00208 | 0.000267 | 1.19e-9 | 1.29e-6 |
| 20 | 4.57e-10 | 3.15e-4 | 0.00208 | 0.000270 | 3.88e-7 | 1.27e-6 |

At 20 kg, the native speed error at four substeps fell from 3.27e-4 rad/s at commit `c38df00` to 4.57e-10 after solving the residual motion of linked bodies together. The primary native run still lags in angle. Exponential prediction reduced angular error while increasing speed error in this case. Inactive limits caused no speed change across the 24 pairs. These results measure accuracy over one second. The [brake sweep](PHYSICS.md#check-motion-throughout-an-action-range) exercises the predictor under a different load schedule.

## Contact frame construction

The [contact_frame_v1 kernel](../portable/rigid/src/contact_frame.rs) accepts one manifold per call. The first four values are the mode and world normal. Each 37-value endpoint contains 22 inertia fields, inverse mass, quaternion, center, sphere radius, velocity and spin. Mode 0 takes N world points followed by 50 output values per point. Each of three 16-value rows contains the axis, both moment arms crossed with that axis, both inverse inertia responses and effective mass. The last two values give the common tangent step and normal approach speed. Mode 1 takes explicit lever arms in the center slots and writes one 16-value row. This lets displacement correction use zero arms even on spheres.

The [host](../src/physics/impulse.ts) copies the results into reusable per-world storage. All three rows retain offsets into that buffer through the final impact receipt. If the buffer grows, earlier rows keep the previous allocation. The host still packs solver inputs. The [v2 kernel](#contact-response-and-rolling-support) classifies sustained contacts.

Build the native addon and Wasm with `npm run rigid:build` in both this checkout and a trusted checkout of `1481186`. Set `prior` to that checkout and run

```sh
node --import tsx --test tests/rigid-rust.test.ts
for run in 1 2 3; do node --import tsx benchmarks/physics/rigid-contacts.mjs "$prior"; done
node --import tsx benchmarks/physics/replay-parity.mjs "$prior" --predict
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
node --import tsx benchmarks/physics/projection-parity.mjs
```

The [contact comparison](../benchmarks/physics/rigid-contacts.mjs) matched 633 steps over 15 cases. All 4,668 game replay ticks matched the prior implementation. Native and Wasm matched over 139 projection ticks. The [binding tests](../tests/rigid-rust.test.ts) check separate contact moments on a moving floor, radius-based lever arms, invalid inputs and receipt lifetime.

Median milliseconds per 50 steps across three runs on the development Mac. Each run alternates host order and discards two warmups before timing seven samples. Compound and payload results varied in direction across runs.

| Scene | Prior | Rust contact frames |
|---|---:|---:|
| 9 lanes | 5.504 | 4.138 |
| 90 lanes | 44.467 | 31.336 |
| Compound restitution curves | 103.880 | 105.560 |
| Payload forward | 26.653 | 25.050 |
| Payload reverse | 26.435 | 28.405 |

## Contact response and rolling support

The [contact_frame_v2 binding](../portable/rigid/src/contact_frame.rs) prepares a manifold and evaluates each point before the solver changes velocities. It reuses the v1 layout after a 27-word header and a world-specific material table. Header inputs are the table length, point count, two material codes, time interval, speed cutoff, signed overlap, sustained-load enable flag, two travel vectors, two acceleration vectors, rolling candidate kind and support quaternion. Slots 25 and 26 return the support plane offset and rolling eligibility. Each active point receives a target speed and sustained flag after the frame rows. Unused capacity is ignored. The material table is copied once per world and refreshed on buffer growth.

Collider travel and acceleration determine the starting gap and expected speed change. The carrier supplies the center, velocity and spin for each point, including on compound bodies. A sustained point needs an initial gap at most 1e-7 mm, an absolute difference of at most 1e-8 mm/s between approach and the acceleration contribution, and zero rebound target. Each point can differ on a spinning body. The host selects candidates using shape, attachment and drive information. Rust checks the support gap and normal speed, then requires a box face for a sphere or two rim contacts for a cylinder. The host still handles contact ordering, multiple supports and dispatch. Rust chooses the independent preload count.

Repeat the [contact frame checks](#contact-frame-construction) with a built checkout of `5726b6f` as `prior`. Also run

```sh
TEST_CHROME=1 node --import tsx --test tests/rigid-rust.test.ts tests/motor-resolution.test.ts
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior" --projection
```

The prior build matched over 633 contact steps, 480 reaction records and 4,668 game ticks. Native and WebAssembly agreed on 139 projection ticks. [Direct tests](../tests/rigid-rust.test.ts) exercise mixed rebound and support within one manifold, threshold equality, curve lookup after growth, box edges, cylinder point counts and invalid packets. These checks establish replay fidelity. Timings varied by fixture.

## Independent contact recovery

The [Rust controller](../portable/rigid/src/relax/independent.rs) runs all independent velocity passes in one call. The host passes the contact count, body count, number of supported bodies, paired preload flag and angular contact flag. The `relax_v2` packet keeps the `relax_v1` geometry, accumulated impulses and velocities. Seven trailing outputs report velocity passes, exhaustion, accepted normal and friction corrections, the two peak factor sizes and friction budget rejections.

Rust performs up to 480 normal preload passes followed by up to 32 velocity passes for sphere worlds or 256 for worlds with angular contacts. If convergence fails, Rust groups contacts in stable breadth-first order through moving endpoints and skips settled groups. Each unresolved group retains its prescribed support velocities. The solver attempts normal correction first. A change in normal load requires another projection for frictional contacts. If normal correction fails, frictional groups try the coupled solver while frictionless groups can use over-relaxation. Exhaustion increments once per independent batch even if multiple groups fail. The host still selects independent contacts, gathers support information and runs joint-linked solves separately.

Build `6aac594` in a trusted separate checkout and set `prior` to that directory. Build both native and browser bindings in each checkout with `npm run rigid:build`. Run from the current checkout

```sh
node --import tsx benchmarks/physics/rigid-contacts.mjs "$prior" --recovery
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
node --import tsx benchmarks/physics/replay-parity.mjs "$prior" --predict
node --import tsx benchmarks/physics/projection-parity.mjs
TEST_CHROME=1 node --import tsx --test tests/rigid-rust.test.ts tests/motor-resolution.test.ts
```

The [extended comparison](../benchmarks/physics/rigid-contacts.mjs) matched the prior contacts, transforms and diagnostic counters over 726 steps across 46 cases. Each of 30 bent chains required a friction correction. Two incompatible moving supports triggered the expected limit once. The [binding tests](../tests/rigid-rust.test.ts) compare interleaved friction and normal groups, a trapped body sharing a wall with a free one, and invalid packet handling on native and WebAssembly. Game replays matched all 4,668 ticks and native and browser projection results matched across 139 ticks.

Median milliseconds per 50 steps across three paired runs on the development Mac. These timings cover the whole simulation step. The extra recovery fixtures verify behavior separately. The results do not establish an overall speedup.

| Scene | Prior | Rust recovery |
|---|---:|---:|
| 9 lanes | 3.007 | 2.885 |
| 90 lanes | 24.419 | 24.462 |
| Compound curves | 72.433 | 73.130 |
| Payload forward | 20.343 | 18.528 |
| Payload reverse | 19.114 | 19.729 |

## Contact packet transfer

The native host lends Rust a typed array. The WebAssembly host writes contact and joint batches directly into the Rust packet allocation. Each solver instance owns its own memory. A change in packet length requests a new view and solver calls refresh views after memory growth. A contact resolves its two endpoint indices once for all three axes. During a joint interval, normal refinement updates velocities and impulses while contact geometry and joint state remain in the packet. The host still packs constraints, dispatches independent and joint-linked groups separately and reads results.

Run the following from the studio directory with the dependencies installed. The temporary directory contains the earlier host code and links to the current dependencies and compiled Rust solver. These commands use a POSIX shell.

```sh
npm run rigid:build
prior=$(mktemp -d)
git archive 9bcffce src package.json | tar -x -C "$prior"
ln -s "$PWD/node_modules" "$prior/node_modules"
ln -s "$PWD/portable" "$prior/portable"
node --import tsx benchmarks/physics/contact-transfer.mjs "$prior"
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
```

The [transfer benchmark](../benchmarks/physics/contact-transfer.mjs) alternates four pairs of fresh Node processes per platform. This isolates runtime optimization of each host revision. Each process runs 24 batches per case, discards five warm-ups and hashes the final impulse, velocity, spin and pass count data from every batch. The two hosts must produce identical hashes within each platform. Each batch repeats a fixed oblique chain of contacting spheres. Timing includes resetting loads and body velocities, packing, solving and reading back results. It excludes constraint construction, collision detection and startup.

Median microseconds per solve on Apple M5 Max with Node 24.22.1. Each cell shows the earlier and current hosts using the same Rust kernels.

| Contacts | Pass limit | Native µs | WebAssembly µs | WASM copy bytes removed per solve |
| ---: | ---: | ---: | ---: | ---: |
| 16 | 1 | 9.91 → 3.25 | 10.32 → 3.76 | 11,144 |
| 16 | 32 | 23.54 → 16.87 | 24.66 → 17.46 | 11,144 |
| 128 | 1 | 80.70 → 29.63 | 83.74 → 31.31 | 88,200 |
| 128 | 32 | 190.69 → 140.12 | 196.44 → 140.08 | 88,200 |
| 512 | 1 | 326.51 → 121.57 | 342.44 → 123.09 | 352,392 |
| 512 | 32 | 775.32 → 577.10 | 806.53 → 578.10 | 352,392 |

The byte counts cover the previous explicit input and output copies. Timing changes include endpoint indexing and buffer reuse. These results describe the contact loop under Node. Browser speed and whole-game speed require separate measurement.

The [replay check](../benchmarks/physics/replay-parity.mjs) compares snapshots at spawn and after every native tick. Return Trip, Dial Catch and Orbit Arcade matched through victories at ticks 892, 170 and 418 respectively. This tests the state exposed by the game session. It does not compare every internal solver variable.

## Sustained contact refinement

A motor pressing against several bodies can require repeated normal-load corrections within one joint solve. The previous host repacked velocities and dispatched each eligible group during a pause in the Rust loop. The host passes ordered, disjoint contact ranges using the layout introduced in `joint_v2`. Rust prepares each eligible sparse system once per call. Its local endpoint IDs exclude fixed supports from coupling, while their velocities still contribute to relative speed. Every second pass from pass index 2, a change of at least 10⁻¹¹ triggers refinement. The solver recomputes relative speeds after each correction, for up to three corrections per group. Groups rejected by the sparse solver continue through the ordinary iterative passes.

The [binding tests](../tests/joint-refinement.test.ts) compare both platforms with the previous interrupted loop, checking all returned body velocities, contact loads, solver pass counts, accepted block counts and peak factor entries. They cover two simultaneous groups, moving supports, reversed row order and friction coupling. The [carriage test](../tests/payload-chain.test.ts) separately checks motion and drive impulses against the predicted mass response. With Lean installed, the four-payload case checks selected loaded and release observations.

To reproduce the previous host, follow the [contact benchmark setup](#contact-packet-transfer) with `0fee437` as the archive revision. Use the current compiled addon for both hosts. Then run

```sh
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior"
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
TEST_LEAN=1 node --import tsx --test tests/payload-chain.test.ts
```

The [paired benchmark](../benchmarks/physics/joint-refinement.mjs) compares every joint observation, payload motion and final solver counters before timing. Each run advances a fresh native world nine ticks under drive and one tick after reversing the motor. Timing excludes world creation and observation. The benchmark alternates host order for 20 pairs and discards the first six pairs. On Apple M5 Max with Node 24.22.1 both configurations reported 63 accepted normal blocks.

| Payloads | Previous median for 10 ticks | Current median for 10 ticks |
| ---: | ---: | ---: |
| 4 | 4.281 ms | 4.296 ms |
| 32 | 33.417 ms | 32.814 ms |

These small differences do not establish a whole-world speedup. The direct binding tests establish that the intermediate host callbacks are gone. The separate correction coupling contact and joint loads after pass 16 still involves the host.

## Constraint island ordering

Use the [contact transfer setup](#contact-packet-transfer) with `4b03ff6` as the archive revision and the current compiled Rust modules. Compare the ordered graph output and downstream state from the studio directory.

```sh
node --import tsx --test tests/contact-groups.test.ts
node --import tsx benchmarks/physics/rigid-contacts.mjs "$prior"
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior"
```

Native and WebAssembly group counts, permutations and classifications matched an independent scan on 400 seeded graphs. Rust tests also switched a single workspace between a 65,536-row hub, isolated rows and a chain. The previous host matched the current native solver for 633 steps across 15 contact cases and at every tick of Return Trip, Dial Catch and Orbit Arcade. The carriage benchmark retained 63 accepted normal blocks with both 4 and 32 payloads. Its ten-tick medians in one run were 4.49 → 4.14 ms and 33.73 → 30.98 ms respectively on Apple M5 Max. These measurements include other simulation work and cannot isolate the graph traversal cost.

## Coupled correction schedule

The previous native and WebAssembly bindings used `joint_v3`. After the first 16 passes the solver checks locked speeds, motor and active stop residuals, normal separation and the projected friction impulse. Predicted drives can send mode 3 to check a limit without applying the stop before drift. Fixed endpoints still affect relative speed but cannot connect components. A component needs at least two rows, a joint and an unresolved row. The original ordered island traversal supplies the schedule. In v3 the host passed selected rows to the coupled solver and recorded accepted reactions.

The packet appends one output count and one slot per joint and contact after the v2 trailer. The first count slots contain one-based row indices in joint then contact index space. A negative index starts a component. Unused slots are scratch. The remaining velocity passes return an empty schedule. The two older entry points retain their formats.

For a compiled baseline, build commit `834f4d7` in a separate studio checkout using the same dependencies and set `prior` to that directory. Build the current bindings with `npm run rigid:build`. Run the three comparisons in [constraint island ordering](#constraint-island-ordering), plus the following checks.

```sh
node --import tsx --test tests/joint-refinement.test.ts
TEST_LEAN=1 node --import tsx --test tests/payload-chain.test.ts
```

Against the saved previous addon and host, all 633 steps across 15 contact cases matched and all 1,480 replay ticks matched across the three games. Both carriage sizes retained 63 normal blocks. A ten-tick median on four payloads went from 3.973 to 4.100 ms and on 32 from 32.695 to 31.638 ms. These mixed timings support no general speed claim. The direct binding tests check interleaved components, a contact reopened by a joint, fixed supports, stale output counts and truncated packets. Lean checks selected observations on the four-payload example. It does not prove the scheduler.

## Coupled velocity correction

The `joint_v4`, `joint_v5` and `joint_v6` bindings run the full velocity interval in Rust. After pass 16, the [solver](../portable/rigid/src/joint.rs) groups unresolved rows. The [velocity correction](../portable/rigid/src/joint/velocity.rs) constructs unprojected axes using the same Jacobian helper as pose correction. It maps active contacts into each connected system, solves for motor impulses, stops and friction, and only publishes accepted corrections. Contacts can continue through pass 128 without returning control to the host. Single isolated mounts without contacts use one pass.

Relative to v2, contact word 65 marks sustained contact. Joint word 14 requests load feedback instead of carrying a term count. Rust computes the weights from contact axes and the projected drive response in endpoint order. The trailer adds the unscaled impulse cap per joint, 22 inertia fields and a quaternion per body, followed by five output counters for accepted normal and friction groups, peak normal and friction factor entries and friction budget rejections. The older bindings remain available for comparison.

For a baseline, build the addon at `1fbfe03` in a separate checkout with the same Node dependencies and set `prior` to that directory. Build this checkout with `npm run rigid:build`. Run from the studio directory.

```sh
node --import tsx --test tests/joint-refinement.test.ts tests/joint-impact.test.ts tests/exponential-joint.test.ts
node --import tsx benchmarks/physics/projection-parity.mjs
node --import tsx benchmarks/physics/rigid-contacts.mjs "$prior"
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior" --projection
```

The [timing harness](../benchmarks/physics/joint-refinement.mjs) alternates builds, discards six warmups per build and reports medians from fourteen samples. Each cell below lists three consecutive run medians in milliseconds on an Apple M5 Max with Node 24.22.1. These times include the rest of each simulation step.

| Workload | Previous host | Rust v4 |
|---|---:|---:|
| 4 payloads, 10 ticks | 2.121 / 2.093 / 2.148 | 1.716 / 1.788 / 1.753 |
| 32 payloads, 10 ticks | 14.859 / 14.846 / 14.627 | 12.364 / 12.393 / 12.248 |
| Weighted rotor, 120 ticks | 56.734 / 55.413 / 55.100 | 51.087 / 49.443 / 49.012 |

The prior build matched across 633 contact steps, 480 single-mount reaction records and 1,480 game ticks. Both payload sizes retained 63 normal corrections. Native and Wasm matched across 139 ticks including an oblique frictional impact and a reversing sustained carriage. The [binding test](../tests/joint-refinement.test.ts) checks the reactions against a two-lock momentum balance. These checks cover discrete samples and specific fixtures.

## Motor travel and load projection

The [Rust predictor](../portable/rigid/src/joint/travel.rs) handles implicit, exponential and sustained velocity motors. Each world owns one `travel_v1` packet. Motors run in order so two drives on the same body see one another’s motion. Travel stops account for the half step of external acceleration already included by free integration.

The packet starts with body count, drive count, duration, command and pending duration. It stores 34 values per endpoint, six velocity components per endpoint, nine saved values per endpoint and 32 values per drive. Command 0 saves physical velocities and predicts drift. Command 1 with duration zero restores the exact pre-probe state after a collision query. With the original positive duration it restores linear velocity including applied acceleration and removes the temporary angular impulse at the **new** orientation. A free body carries world angular momentum across the rotation. A body locked to an axis carries the spin increment directly. Nested predictions and unmatched restores fail.

The [tick scheduler](../portable/rigid/src/motion/schedule.rs) uses `schedule_v3`. Each eligible motor sample adds its 22-value drive row, twelve velocity components and twelve load components to the earlier twelve fields. Rust computes projected speed, load and capacity before checking whether the motor can use fewer subdivisions. The [joint solver](../portable/rigid/src/joint.rs) retains the `joint_v5` layout within v6, extending v4 with a preparation flag and six external load components per body. All three paths use one projection formula. Preparation adds half of the external kick, resolves the joint constraints and removes the unconstrained kick before full integration. The host still selects eligible drives and supplies target settings.

Build the addon at `0d922fc` in a separate checkout using the same dependencies. Set `prior` to that checkout and run these checks in the current checkout. The Chrome command also exercises offline playback.

```sh
npm run rigid:build
TEST_CHROME=1 node --import tsx --test tests/motor-travel.test.ts tests/motor-resolution.test.ts
node --import tsx benchmarks/physics/replay-parity.mjs "$prior" --predict
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
node --import tsx benchmarks/physics/projection-parity.mjs
```

The [direct tests](../tests/motor-travel.test.ts) check load equilibrium, signed saturation, travel limits, consecutive drives, exact rollback and rotated inertia on native and WebAssembly. The [replay harness](../benchmarks/physics/replay-parity.mjs) matched the prior game snapshot at each of 3,188 ticks across three prediction modes. Return Trip won at tick 892 with implicit prediction and 893 with exponential and sustained prediction. Dial Catch won at tick 170 in all three modes. The original three game replays matched over another 1,480 ticks. These fixtures measure replay fidelity. They do not establish a speedup or remove the host from the simulation loop.

## Motor controls and observations

The native and WebAssembly solvers use [joint_v6](../portable/rigid/src/joint.rs). The host packs the five endpoint and lock fields followed by mode, lower and upper bounds, damping, stiffness, maximum effort, target, coordinate, limits enabled and a reserved zero. An axial row follows the locks for every slider and hinge. [Rust](../portable/rigid/src/joint/control.rs) consumes these settings in place, so callers must repack them before the next solve. Rust derives the interval gain, speed limits and impulse cap. During preparation predicted drives report excess speed and defer limiting to travel integration. Passive limits apply immediately.

A final flag of 1 requests eight output words per joint immediately before the flag. They contain the linear and angular sums of squared lock speeds, signed speed excess, free proposal flag, leading and trailing durations, free impulse and drift. A flag of 0 omits these words and skips observation. The free proposal uses the final neighbor velocities and leaves the accepted impulse unchanged.

To reproduce, repeat the [motor travel checks](#motor-travel-and-load-projection) with a built checkout of `c41c407` as `prior`, then run

```sh
node --import tsx --test tests/mount.test.ts
node --import tsx benchmarks/physics/rigid-contacts.mjs "$prior"
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior" --projection
```

All 4,668 game ticks, 633 contact steps and 480 reaction records matched the prior build. Native and WebAssembly matched over 139 projection ticks. Three paired runs on the development Mac reduced median time by 3–7% for four payloads, 7–13% for 32 payloads and 5–11% for the rotor. These are local results for those fixtures. Both builds still use the Node simulation host.

## Coupled motor trials

The [Rust correction loop](../portable/rigid/src/relax/coupled.rs) receives one packet per selected island. The original `coupled_v1` interface includes joint and stop axes, contact frames, scalar loads, velocities, motor data and the friction solver's bandwidth ordering. The current host uses [automatic layout](#automatic-friction-layout). Rust assembles sparse normal equations or a bordered friction system and remeasures residuals after applying increments. It also handles pose and drift corrections on proxy velocities. The host still constructs geometric axes, chooses shared bodies and records reaction vectors.

For a nonlinear motor, the derivative depends on the part of the interval spent below the effort cap. Rust uses the same capped integrator for the tangent and the acceptance check, including the acceleration due to sustained contact. Each of up to twelve trials starts from the original scalar solution. Every motor must meet the speed tolerance, effort bound and stop direction test. Return codes are 1 for acceptance, 0 for rejection and −1 for malformed input. Only accepted trials publish body velocities, row impulses and the motor and stop split. Diagnostic counters can change on rejection.

The direct [binding tests](../tests/coupled-correction.test.ts) press a unit mass against a fixed wall. At unit target speed and damping 0.1, the resting motor and wall impulses each have magnitude 0.1 over one second. With friction 0.4 and initial tangential speed 1, the final tangential speed is 0.96. With damping 1 the trial budget runs out. The tests compare the complete state after rejection with the input on native and WASM. Rust tests also cover free exponential travel, an engaged stop and malformed buffers. The Lean check covers selected payload observations, not every branch of this algorithm.

To reproduce, use a separate checkout of `b44fb7b` with its own compiled addon as `prior` and build the current bindings. Run the three comparisons under [constraint island ordering](#constraint-island-ordering) and the following checks.

```sh
node --import tsx --test tests/coupled-correction.test.ts
TEST_LEAN=1 node --import tsx --test tests/payload-chain.test.ts
```

On Apple M5 Max, the [ten-tick carriage test](../benchmarks/physics/joint-refinement.mjs) alternated the order of the builds, discarded six pairs and took the median over fourteen pairs. The motor reverses on the last tick. Both sizes matched motion, joint observations, diagnostic counts and 63 normal blocks.

| Payloads | Previous | Current | Time reduction |
| ---: | ---: | ---: | ---: |
| 4 | 4.376 ms | 3.212 ms | 26.6% |
| 32 | 33.536 ms | 21.350 ms | 36.3% |

The 15 contact cases matched over 633 steps and the three game replays matched at all 1,480 ticks. Timing varies across scenes. In the separate contact run the reverse payload case took 42.37 ms versus 38.39 ms previously in one sample. The carriage medians do not establish a general runtime speedup.

## Automatic friction layout

The native and WebAssembly `coupled_v2` entry points handle contact-only friction refinement and coupled joint correction. They share the same [layout planner](../portable/rigid/src/friction/layout.rs), solver and rejection rules. The packet contains joint axes followed by contact triples. The v4 joint solver prepares this packet internally. Header slot 4 selects the bordered solve directly when requested. Slot 5 and axis slot 23 are reserved zeros. The original `coupled_v1` accepts an explicit permutation for comparison.

The automatic path waits until friction or a failed sparse correction requires a bordered solve. It keeps the three axes of each contact contiguous and traverses the remaining local connections in breadth-first order after each hub selection. Fixed supports contribute velocity without linking islands. A local body between two hubs also moves into the border to avoid a singular local block. The planner and matrix allocator use the same work limit. Rejection leaves velocities, load estimates and reaction impulses intact.

For reproduction build the current native and WebAssembly modules with `npm run rigid:build`. Set `prior` to a trusted checkout of `fb9c0d6` built with its own native module. From the current studio directory run

```sh
node --import tsx benchmarks/physics/friction-layout.mjs "$prior"
node --import tsx --test tests/coupled-correction.test.ts tests/impulse-verification.test.ts
node --import tsx benchmarks/physics/rigid-contacts.mjs "$prior"
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior"
```

All 200 seeded systems matched the previous solver in acceptance, velocities, spins, impulses and diagnostics. Of those, 115 succeeded, 29 exceeded budget and 56 otherwise rejected the candidate. The tests cover chains, stars, connected hubs, repeated endpoints, preloaded contacts and mixed joint rows. The two bindings also agree on a moving hub with 32 contacts, including the momentum check.

Across 15 contact cases, all 633 steps matched. Return Trip, Dial Catch and Orbit Arcade matched over 1,480 replay ticks. On Apple M5 Max the ten-tick carriage medians moved from 3.224 to 2.898 ms with four payloads and from 22.139 to 20.670 ms with 32. Both retained 63 normal blocks. The reverse payload contact case took 38.51 ms versus 36.43 ms in one run. These scene measurements include work outside layout selection.

## Normal and spring refinement

Use a separate trusted checkout of fdd3111 with dependencies and its own compiled native addon. Set `prior` to that studio directory. Build the current native and WebAssembly kernels with `npm run rigid:build`, then run from the current studio directory.

```sh
node --import tsx --test tests/spring-kernel.test.ts
node --import tsx benchmarks/physics/spring-parity.mjs "$prior"
```

Across the oscillator, pendulum wave, three parallel springs, 128 parallel springs and 128 cables on both native and Rapier adapters, all 130 recorded frames and 120 post-step observations of solver state and impulse transfers matched the baseline. Each adapter exercised 24 sparse groups and 25 matrix-free groups with zero unresolved groups. The spring solver retains the scalar result if refinement fails.

The independent moving-support check expects impulse 27.5 / (1 + 10n) per spring for n = 1, 3 and 128 on both native and WebAssembly. These cases check numerical agreement for the selected inputs. They establish neither a general convergence guarantee nor a performance gain.

## Spring assembly

Build the current kernels with `npm run rigid:build`. Set `prior` to a trusted studio checkout of df30eca with its own built native addon and dependencies. Run from the current studio directory.

```sh
node --import tsx benchmarks/physics/spring-parity.mjs "$prior" --time
node --import tsx --test tests/{spring-kernel,springs,runtime-physics}.test.ts
```

Both adapters matched the previous build on seven scenes each. The comparison checks 182 frames, solver profiles and 168 post-tick sets of axis observations and impulse transfers. The moving support cases include offset anchors and a force active for four ticks. They omit energy accounting because the prescribed support can do work. The five undriven scenes per adapter include energy. The Vite game test also compares an offset damped oscillator using the embedded WebAssembly module against the host addon.

The direct check starts with a 2 kg body, a 2 mm lever and inverse inertia 0.25 about Z. Gravity and external force predict +0.2 mm/s at the center. The applied torque predicts +0.1 rad/s, canceling that speed at the anchor. The support moves at +1 mm/s. The equation J = 3 − 0.5(−1 + 1.5J) gives 2 kg mm/s. Native and WebAssembly agree on the impulse, final predicted velocities and 45 kg mm²/s² stored energy before the step.

Local medians in milliseconds for 40 ordinary world steps on Apple M5 Max, Node 24.22.1. Each path warms up three times and runs nine measured trials with alternating order. World creation and cleanup are outside the timer. These short timings include the backend and host and can vary with scheduling and JIT compilation.

| Scene | Native before | Native after | Rapier before | Rapier after |
| --- | ---: | ---: | ---: | ---: |
| Oscillator | 0.442 | 0.304 | 0.638 | 0.405 |
| Pendulum wave | 1.418 | 0.868 | 1.818 | 1.097 |
| Moving axial | 0.647 | 0.568 | 0.920 | 0.818 |
| Moving point | 0.736 | 0.541 | 0.892 | 0.730 |
| Three parallel | 0.699 | 0.483 | 1.148 | 0.802 |
| 128 parallel | 19.175 | 11.889 | 21.460 | 14.344 |
| 128 cables | 3.903 | 2.054 | 3.633 | 1.916 |

## Mount geometry

Use a separate trusted checkout of 42710ef as `prior`. Build the native addon in each checkout with `npm run rigid:build` and run the following in the current studio.

```sh
node --import tsx --test tests/mount.test.ts
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior"
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
node --import tsx benchmarks/physics/hinge.mjs
node --import tsx benchmarks/physics/motors.mjs
```

The `mount_v1` packet starts with a kind and two 40-value endpoint records. Each record contains the free-motion inertia layout, inverse mass, orientation, position, spin, local anchor and local mount quaternion. Output starts at slot 81 with both world lever arms, the primary direction, relative orientation, axial translation and number of locks. Slots 96 through 227 hold up to six contiguous 22-value velocity rows. The remaining twelve values pair displacement error with an angular flag. The motor row follows all locked rows. A failed calculation leaves the original packet untouched.

The current `mount_v2` adds three outputs at indices 240–242. They hold the hinge angle or slider distance (zero for other mounts), squared linear gap and a drift eligibility flag. Eligibility requires every locked error to be below 1e-6 in magnitude. Pose and velocity solves use the [same signed coordinate](../portable/rigid/src/joint/mount.rs). The binding tests cover equivalent quaternion signs and distinguish free travel from lateral separation.

For a fixed pivot and a body of mass 2 kg with central inertia 4 kg mm² about X, the angular speed change per unit angular impulse is 1 / (4 + 2 L²) for a perpendicular arm L in mm. The binding tests cover L equal to 0, 2, 10,000 and 1,000,000. They check the pivot's tangential speed and the inverse inertia. Rust repeats projection when the squared mass-weighted norm falls below one percent of the original. The tests also check constrained directions, incompatible spin, singular mounts and malformed packets.

The previous and current native builds produced identical transforms, joint readings and 480 substep reaction records over 60 ticks each for four tilted, moving joint types. The hinge and slider reverse their drive halfway through. The carriage test compares reactions, payload motion and diagnostics with four and 32 payloads. In one alternating run on an Apple M5 Max, median times for ten ticks changed from 2.865 to 2.703 ms and 17.486 to 17.941 ms respectively. A repeat measured 3.140 to 3.042 ms and 22.057 to 19.347 ms respectively. The timings give no consistent speed advantage.

All 1,480 snapshots after input ticks matched across Return Trip, Dial Catch and Orbit Arcade. The native-only Vite bundle also matched the host addon on the complete sequence of reaction records and final state during a 12-tick Dial Catch slider reversal. The physical pendulum's largest native relative period error was 0.000115 across two amplitudes and two substep counts. Dial Catch won on tick 170 at one, two, four and eight substeps. Its largest absolute final energy residual was below 6 × 10⁻¹¹ J.

### Joint pose correction

The native and WebAssembly builds share [pose correction](../portable/rigid/src/joint/pose.rs). Run `node --import tsx --test tests/joint-projection.test.ts` after `npm run rigid:build`. The tests check equal and opposite momentum changes, gap repair at zero drift time, travel stops, rotation limits and a slider with both rotations constrained. That slider has only two independent rows.

The 174 doubles in `project_v1` include a 16-value header, two position and quaternion records, two linear and angular velocity records and space for six rows in mount order. The header holds lock count, inverse masses, drift interval, stop flag, axial coordinate and limits, two result slots for peak error and stop activation, then six lock errors. Free drift uses the initial directions with current errors. Travel stops use the current direction and affect pose alone. A stop ends repeated curvature impulses for the connected group.

For a coupled correction the host passes `displace_v1` a drift interval and a 19-value record per dynamic body containing pose, velocity, translation and rotation increment. An excessive rotation during drift (over 0.5 rad) rejects the group. The host discards the entire scratch buffer on failure and continues sequential passes. Pose-only repair caps each rotation at 0.5 rad.

Compared with `2d33808`, the four joint fixtures matched exactly over 480 reaction records. The three game replays matched across 1,480 ticks. Two alternating runs measured median time over ten ticks with four payloads at 4.079 → 3.882 ms and 5.061 → 4.679 ms. With 32 payloads the results were 29.628 → 29.765 ms and 31.037 → 30.305 ms. Other validation ran on the same host. The larger case showed no consistent speed advantage.

### Joint projection scheduling

The shared [Rust loop](../portable/rigid/src/joint/projection.rs) updates all enabled mounts in order. A world keeps one buffer with inertia, local frames, limits, body states and the starting constraint rows. The original `projection_v1` sequential solve crosses the host boundary once unless it needs a coupled refinement. After pass 4 the solver can request a coupled drift correction. After pass 16 it can request a pose correction. With v1 the host assembles these rows and returns the corrected states to the same buffer. The [v2 path](#coupled-joint-projection) performs both refinements inside Rust. Rust stops at a peak error below 10⁻¹⁰ or after 24 passes. It rechecks the last pose before recording a limit hit.

A separated mount can inherit a gap when it becomes active. Its first repair leaves velocities unchanged. Shared bodies can receive repeated curvature impulses only when every joint in the group has a valid drift start and each endpoint spins through less than 0.25 radians at its initial speed over the interval. A travel stop suppresses further curvature impulses for the group.

To reproduce, build the addon with `npm run rigid:build` in this checkout and a separate checkout of `d47f7ae`. Set `prior` to that checkout's studio directory.

```sh
node --import tsx --test tests/joint-projection.test.ts tests/joint-residual.test.ts
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior" --projection
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
```

The two versions agreed exactly on 480 joint reaction records and 1,480 game ticks. The weighted rotor matched at all 120 ticks with 477 coupled drift corrections. Three conflicting mount fixtures each hit the limit four times, matching the previous diagnostics. Native and WebAssembly packets also agreed on momentum, stop handling, disabled mounts and resuming after both coupled passes.

Local ten-tick carriage medians on Apple M5 Max, in milliseconds. Each run alternates builds, warms up six pairs and measures fourteen pairs. The motor reverses on tick ten.

| Payloads | Before, run 1 | After, run 1 | Before, run 2 | After, run 2 | Before, run 3 | After, run 3 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 3.583 | 3.138 | 4.034 | 3.335 | 3.717 | 3.180 |
| 32 | 24.566 | 21.729 | 25.797 | 22.137 | 25.589 | 21.804 |

These timings cover this workload on one machine. A separate run concurrent with the full test suite measured 119.897 → 118.088 ms with 32 payloads. Other workloads and machine load can substantially change the difference.

### Coupled joint projection

The production `projection_v2` binding keeps the entire projection in [one Rust call](../portable/rigid/src/joint/projection/refinement.rs). It appends four initial quaternion components per body and six diagnostic counters to the sequential packet. The host supplies starting axes and orientation before integration. It reads back the completed poses, velocities and counters after all passes.

At pass four the solver pairs current errors with the original unmodified constraint directions and the starting inverse inertia. Drift correction changes physical velocities. At pass sixteen it recomputes the directions and inverse inertia at the current pose and adds both sides of travel limits. This repair only moves the pose. Fixed supports and disabled links never join otherwise independent systems. If a drift correction would turn any body more than 0.5 radians, the solver discards the correction for the entire connected group and continues the sequential solve.

Build the addon in this checkout and a checkout of `6cf3d3c`. Set `prior` to the latter directory. The WebAssembly check runs in a separate Node process to isolate cached bindings.

```sh
npm run rigid:build
node --import tsx benchmarks/physics/projection-parity.mjs
node --import tsx benchmarks/physics/joint-refinement.mjs "$prior" --projection
node --import tsx benchmarks/physics/replay-parity.mjs "$prior"
```

Native and WebAssembly agreed on transforms, joint states and diagnostics over 128 ticks. The earlier host and the new native build matched on all 477 drift solves in the 120-tick weighted rotor, the three conflicting fixtures, 480 reaction records across four joint types and all 1,480 game ticks.

Local medians on Apple M5 Max in milliseconds for three runs. Each alternated builds, discarded six warmup pairs and measured fourteen pairs. World construction and destruction are excluded. The weighted rotor exercises frequent simultaneous corrections. The carriage cases show little change.

| Workload | Previous 1 | Rust 1 | Previous 2 | Rust 2 | Previous 3 | Rust 3 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Weighted rotor, 120 ticks | 125.324 | 85.689 | 126.778 | 84.741 | 125.530 | 84.479 |
| Four payloads, 10 ticks | 3.113 | 3.221 | 3.440 | 3.448 | 3.193 | 3.174 |
| 32 payloads, 10 ticks | 21.444 | 20.673 | 21.506 | 21.016 | 21.917 | 22.743 |

### Rotating beams and ball sensors

The shared Rust [segment search](../portable/rigid/src/sphere/arc.rs) receives a 54-double packet per candidate. It interpolates shortest-arc motion, accounts for offset pivots and searches left first with a 38-bit time tolerance. The [interval search](../portable/rigid/src/entry.rs) also serves strands at 24 bits. If the search budget expires without a sufficiently tight bracket the caller gets an explicit error. Initially overlapping pairs belong to the endpoint checks. Uniform-radius segments use a clamped projection against spheres.

Use the [contact setup](#contact-packet-transfer) with revision `95f329f` and run `node --import tsx benchmarks/physics/segment-arc.mjs "$prior"`. To reproduce the original kernel timings build the matching native addon in each checkout. The benchmark alternates the hosts, discards three warmups and takes seven samples each. It times the segment queries only.

Across 144 moving sphere, cylinder and box cases both builds found 108 hits. Entry fractions matched and maximum distance change was below 3 × 10⁻¹⁴ mm. Two local median times fell from 11.49 to 6.02 ms and 11.36 to 6.05 ms per batch. Separate [binding tests](../tests/segment-arc.test.ts) check analytical contact points, rotating offset sensors and target arcs on native and WebAssembly.
