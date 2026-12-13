# Physics comparison benchmark

Run from `studio/`. The default runs both backends and prints one JSON document to stdout.

```sh
npm run -s physics:bench
npm run -s physics:bench -- --backend rapier --repeats 21
npm run -s physics:bench -- --backend native
```

[The benchmark](../tools/physics-benchmark.ts) clones [the marble example](../examples/physics.json) in memory, sets `physics.backend`, calls `evaluate(scene)` and runs `simulate(frame, steps, stride)` at 120 Hz. It never opens a project store. A backend error or replay mismatch sets a nonzero exit status. The other requested backend still runs. Accuracy and timing are measurements without pass thresholds.

## Measured results

One local run on Apple M5 Max, macOS arm64, Node v24.22.1, with `exploratium-spheres-v1` and `rapier3d-compat` 0.21.0. Values are rounded. Both solvers were measured through the studio adapters.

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
| Median time for 240 steps (ms)                  |     0.234 |    2.007 |
| Median amortized cost (µs/step)                 |     0.976 |    8.364 |

## Reading the measurements

**Free fall.** Only the marble participates. From rest at 50 mm, the exact center height is `50 − 9810 t² / 2` mm for time in seconds. Signed errors use measured minus exact. At length unit 10 the adapter previously reached about 4000 mm/s and finished at −3138.66 mm. With length unit 100, explicit 0.01 mm contact tolerance, 0.02 mm prediction distance and eight solver iterations, it finished at −4860.11 mm versus the exact −4855 mm. This fixture checks one second of fall. Faster scenes need their own calibration.

**Elastic rebound.** The 6 mm radius marble travels straight down at 250 mm/s in zero gravity toward the fixed tray. Both restitution values are 1. The exact center height is `6 + 250 |t − 0.176|` mm. Impact falls between steps 21 and 22. The benchmark checks all 60 steps and estimates outgoing speed from the height change between steps 40 and 60. Dividing by 250 gives measured restitution. The native solver reflects the remaining normal travel after contact. That correction is exact for this planar, constant-speed test. Oblique, accelerating and multi-body contacts can have larger errors. Sampling once per step can miss penetration between samples.

**Resting contact.** The center starts at 6 mm, tangent to the tray, with zero velocity and restitution under −9810 mm/s² gravity. Each of 600 steps is compared with that original height. Negative drift indicates sinking into the tray.

**Replay and timing.** The original three bodies retain their example velocities and contact settings. Replay compares two fresh worlds from the same evaluated input, including every transform at steps 0 through 240. This checks repeatability within one process and build. It gives no cross-platform guarantee.

Timing uses three warmups followed by 11 timed calls by default. Each call samples only the initial and final transforms. The reported cost divides median wall time by 240 and includes preparation, world creation, sampling and cleanup. Scene evaluation and initial module loading occur outside the timer. Inspect `samplesMs` for runtime variation.

These small scenes exercise a single dynamic sphere and at most two fixed boxes. They establish neither general solver equivalence nor performance on stacks, many-body collisions, joints or other collider shapes.
