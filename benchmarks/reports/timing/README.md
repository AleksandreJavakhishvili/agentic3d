# Recovering a robot motion after a support failure

[Watch both loops](playback.mp4) · [Playback GLB](result.glb) · [Scene](result.json) · [Measurements](scores.json)

![The same edited squat at two playback speeds](preview.png)

The second squat uses 72% of the original body displacement. Both clips in the video use the same edited poses and 192 fps bake setting. They play at their own speeds for ten seconds, completing five and four loops respectively. Labels describe the worst sampled support margin across each clip.

The task specifies a 24 mm reserve inside the footprint of the soles. This is a test parameter. The engine estimates the required support point from the supplied masses, rotational inertia, gravity and sampled motion. The clip must also pass friction, link, bend, planted-foot, loop, head orientation and source pose checks. The first two attempts measured the unchanged clip and rejected an edit that tapered near the endpoints. The next three used the same uniform gain.

| Duration | Minimum sampled margin during fitting | Outcome |
|---|---:|---|
| 2.00 s | 23.158 mm | Rejected |
| 2.25 s | 23.930 mm | Rejected |
| 2.50 s | 24.650 mm | Accepted |

The six requested rates were 24, 48, 120, 235, 238 and 239 Hz. A separate sweep using the same support evaluator checked every integer rate from 24 to 239 Hz. The test rounds to whole sample intervals per clip. The lowest margin was 24.6495 mm at a requested 235 Hz. Independent Three.js playback sampled 4,801 poses with zero measured foot drift and maximum joint gap below 0.0018 mm. It checks geometry, while the support calculation uses the engine's model.

## Why verify several rates

A separate 96 fps export cleared an 18 mm reserve at 24, 48, 120 and 239 Hz. At 235 Hz it measured 17.472 mm. The script reproduces that failure. Finite differences across linear key segments depend on how the sampling times fall relative to the keys. The two experiments use different bake rates and thresholds. The selected clip passes the tested samples, without a continuous guarantee or a physical robot validation.

Run from studio after building the rigid runtime. Add `--no-movie` to skip Chromium and FFmpeg.

```sh
AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/reports/timing/run.mjs
```
