# Second robot revision with a support requirement

One fresh agent received the [brief](brief.txt), the original Sway JSON and access to the existing mass model. The target was a second squat at 65% displacement, a 72 fps clip and at least 2 mm of inertial support margin at four rates. The [agent generator](generate.mjs) uses custom interpolation and the shared two-link solver. The [separate SDK follow-up](check.mjs) uses fitExcursion at the source rate and smoothMotion at the delivery rate. Both preserve the original head rotation track.

| Independent check | [Agent](result.glb) | [SDK follow-up](engine.glb) |
|---|---:|---:|
| Maximum link gap at 720 Hz | 0.00685 mm | 0.00705 mm |
| Foot drift | 0 mm | 0 mm |
| Minimum support margin at 24 Hz | 24.68 mm | 24.68 mm |
| At 48 Hz | 23.98 mm | 23.97 mm |
| At 120 Hz | 20.15 mm | 20.08 mm |
| At 240 Hz | 6.87 mm | 6.79 mm |

[Measurements](scores.json) include world bounds through the first second, checked at the original 24 Hz keys, and 1,441 geometry samples in the shared Three.js scorer. Both outputs use the same engine for the support check. The results depend on the [load assumptions](../loads.mjs). The agent spent [94.397 seconds and 245,634 tokens](usage.json), including 223,208 cached input tokens. This covers the complete agent session. The follow-up was outside the session. There was no paired Blender trial or agent timing of the SDK follow-up here.

Run from the repository root after building the Rust backend.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
node --import tsx benchmarks/sway/transfer/generate.mjs
node --import tsx benchmarks/sway/transfer/check.mjs
```
