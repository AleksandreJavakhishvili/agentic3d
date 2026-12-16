# Revising a planted squat

[Watch both agent deliveries](playback.mp4) · [Brief](brief.txt) · [Agent usage](usage.json) · [Playback measurements](scores.json)

![Second squat at 1.5 seconds](preview.png)

Two fresh agents received the same motion revision brief and tool-specific launch instructions. The Agentic3D agent received the [native scene](../agentic3d/result.json) and the SDK entry point. The Blender agent received its [GLB](../agentic3d/result.glb) and the Blender executable path. Neither received a suggested solver. Their sessions ran concurrently on the same machine. Both passed the independent motion checks on their submitted deliveries, so neither needed another correction round.

| Agent workflow | Agentic3D | Blender |
|---|---:|---:|
| Seconds including the agent's own checks and retries | 74.184 | 73.307 |
| Tool calls | 8 | 5 |
| Uncached input tokens | 12,039 | 9,281 |
| Cached input tokens | 134,740 | 73,262 |
| Output tokens | 2,594 | 2,724 |
| Total tokens | 149,373 | 85,267 |
| Largest sampled link gap in mm | 0.06067 | 0.06067 |
| Foot drift in mm | 0 | 0 |

The times were within one second. Agentic3D used 75% more tokens including cached input. Prices and actual charges are unknown. Totals exclude orchestration, independent scoring and engine development. The [Agentic3D agent](agentic3d/generate.ts) computed joint positions with Three.js and exported through the SDK. The [Blender agent](blender/generate.py) edited the binary animation directly with Python and NumPy inside Blender, then imported it for verification and native saving. This trial cannot rank the two built-in IK solvers. The Agentic3D export includes a camera and lights. The shared player hides embedded lights and uses its own camera and lighting for both.

## Engine follow-up

The [integrated version](solve.mjs) uses one SDK fit with two linked legs. Both the gain calculation and two-link math run in Rust. The motion adjustment keeps the original keys before and including one second, replaces only interior limb keys and retains the closing pose. Exported travel fell from 42 to 29.4 mm on the second squat. The [independent checker](check.mjs) measures the same body trajectory, planted feet and joint accuracy on all three outputs. This engineering follow-up ran separately from the timed sessions. We have no fresh agent cost measurement for the combined command yet.

The checker compares the entire material list, head direction and body displacement at 49 frames, and mesh bounds through the first second. The shared Sway scorer samples contacts, attachments and loop closure at 240 Hz. A sampled pass can miss shorter errors and says nothing about dynamic balance or force limits.

## Physical support follow-up

The second run of solve.mjs adds a [support requirement](support.json) to the integrated edit only. It uses the existing [Sway mass and inertia estimates](../loads.mjs), gravity of 9,810 mm/s², static friction coefficient 0.6 and 2 mm minimum support margin. With two attempts allowed, the original missed the travel target. The revised candidate met that target and failed the combined support requirement, so the guarded command returned no change.

| Observation rate | Failing samples | First failure |
|---|---:|---:|
| 24 Hz | 0 | — |
| 48 Hz | 0 | — |
| 120 Hz | 7 | 0.167 s |
| 240 Hz | 32 | 0.083 s |

Both first failures occur in the untouched first second. The estimate depends on the assumed loads and on finite differences across piecewise linear playback. A finer grid can expose velocity changes near keyframes that coarser sampling smooths out. These results flag a sensitivity in delivered motion. They cannot predict whether a physical robot would fall. The original timed task specified joint positions and planting only.

## Reproduce from the repository root

The submitted deliveries are included. To refresh the two artist files, run the first two generator commands with Blender 4.5.3 on the path. For only the integrated example and numerical comparison, skip the artist generators and add --no-movie to the last command.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
d=benchmarks/sway/reduction
node --import tsx "$d/agentic3d/generate.ts"
blender -b --factory-startup --python-exit-code 1 -P "$d/blender/generate.py"
node --import tsx "$d/solve.mjs"
node "$d/check.mjs"
```

## Smoothing through the original keys

The [interpolation experiment](smooth.mjs) uses the original Agentic3D agent's submitted 70% revision. It keeps all 49 authored poses on each track and evaluates the original support settings at ten observation rates. These include the four original rates and six additional rates through 299 Hz. The [report](smooth.json) records all attempts, including failures. This follow-up changes the export rate and is separate from the timed 24 fps assignment.

| Export | Failing samples at 240 Hz | Minimum margin at 240 Hz |
|---|---:|---:|
| Original linear, 24 fps | 32 | −490.00 mm |
| Same linear motion, 72 fps | 32 | −490.00 mm |
| Same linear motion, 240 fps | 32 | −490.03 mm |
| Cubic resampling, 48 fps | 15 | −12.54 mm |
| [Cubic resampling, 72 fps](smooth.glb) | 0 | 6.79 mm |

The 72 fps cubic result passed all ten rates with a smallest observed margin of 4.18 mm at 299 Hz. The independent geometry check at 720 Hz measured zero planted-foot drift and a peak joint gap of 0.0071 mm. The source cubic is twice continuously differentiable. The exported GLB still interpolates linearly between denser samples. Velocities can still jump there. These sampled passes give no guarantee at arbitrary rates or with different load assumptions. A [regression test](../../../tests/smooth-motion.test.ts) using only body and head point masses rejects 72 fps and passes at 96 fps.

Reproduce with `node --import tsx benchmarks/sway/reduction/smooth.mjs` from the repository root. See also the [65% revision](../transfer/README.md) with a fresh agent.
