# Encore · character creation, animation and revision

[Watch the original pair](playback.mp4) · [Watch the revision](playback-edit.mp4) · [Camera experiment](playback-edit-reframed.mp4)

![First delivery at half a second](preview.png)
![Revision at half a second](preview-edit.png)

Two fresh agents received the same [brief](brief.txt) and tool-specific launch instructions. One used the Agentic3D SDK at d317746, one used Blender 4.5.3. Two new agents then received the corresponding source folder and [revision](revision.txt). All used the same model. Each pair worked concurrently on one computer. Each artist chose its own geometry, timing, verification and review strategy. The shared Three.js player uses identical lighting and camera for both GLBs. This compares authoring and delivery. It cannot rank the native renderers.

| Task | Agentic3D seconds | Blender seconds | Agentic3D tokens | Blender tokens |
|---|---:|---:|---:|---:|
| Design and animate | 209.037 | 240.381 | 343,871 | 249,909 |
| Revision | 59.107 | 75.276 | 117,487 | 153,244 |
| Sum | 268.144 | 315.657 | 461,358 | 403,153 |

[Aggregate usage](usage.json) includes cached input (417,148 vs 367,560 tokens combined), uncached input and output. Both workflows used 20 tool calls. Time is summed artist task duration. Coordination, judging and engineering are excluded. Example weights in the cost calculator are illustrative. Actual billing is unknown. This single comparison found 15% less artist time and 14% more total tokens for Agentic3D.

## Blind review

Two independent agent reviewers saw six chronological frames per model per stage without labels. The second reviewer saw reversed order. They split on original design polish. One liked the owl's mechanical eyes and silhouette. The other favored the penguin's face and trim. Both preferred the penguin for gesture readability, revision fidelity and overall delivery. They cited separated baton poses and more expressive free-hand and head movement. The stills cannot establish timing or perceived smoothness.

## Playback evidence

| Delivery | File bytes | First stroke mm | Second stroke mm | Ratio | Restart velocity change mm/s |
|---|---:|---:|---:|---:|---:|
| [Owl](agentic3d/result.glb) | 336,148 | 147.20 | 106.03 | 72.0% | 50.52 |
| [Penguin](blender/result.glb) | 3,081,184 | 117.83 | 90.16 | 76.5% | 17.23 |
| [Revised owl](agentic3d-edit/result.glb) | 343,400 | 147.25 | 76.43 | 51.9% | 46.22 |
| [Revised penguin](blender-edit/result.glb) | 3,031,500 | 117.81 | 62.42 | 53.0% | 17.34 |

[Checks](scores.json) found zero glTF errors or warnings, one two-second clip, stationary named shoes at floor level and a maximum restart gap below 0.00001 mm in each file. Both revisions met the requested 40–70% range. At 96 Hz the independent consumer tracks the baton vertex traveling the greatest total distance and measures its vertical range in each second. It compares incoming and outgoing velocity vectors over one interval at every mesh vertex. Acceleration and differing movement amplitudes can affect this statistic. The Rust audit separately samples ten subdivisions per key interval, so extrema can differ slightly. Both methods can miss brief events.

## Camera experiment after review

![Alternate shared view at 0.625 s](preview-edit-reframed.png)

To investigate foreshortening, measure the projected distance between the tip and the vertex farthest from it at rest. Of six orthographic views the player selects the largest minimum across all four deliveries. It fits a shared frame around both models over 48 poses. The revised owl's minimum projected span rose from 1.14 to 42.69 mm and the revised penguin's from 75.95 to 100.76 mm. The models and animations are unchanged. This changes the face angle and framing. It does not check occlusion or establish a new review outcome.

## Reproduce

Run from studio with the native and WebAssembly rigid builds available. The player needs Chrome and ffmpeg. Artist source files and editable projects are alongside each GLB. The Blender files are benchmark assets only.

```sh
node --import tsx benchmarks/encore/score.mjs
node benchmarks/encore/view.mjs
node benchmarks/encore/view.mjs --edit
node benchmarks/encore/view.mjs --edit --reframe
(cd benchmarks/encore && sh blind.sh "$(mktemp -d)")
```

With private single-task logs, run the shared calculator as `node benchmarks/lamp/usage.mjs owl-first penguin-first owl-edit penguin-edit`. Publish only aggregate counters.

## Visibility check after review

Run `node --import tsx benchmarks/encore/visibility.mjs` to compare [pixel counts and occluders](visibility.json) from native Rust and WebAssembly against the submitted GLB hashes. This experiment keeps span at 340 mm, target at [0, 0, 107] mm, and resolution at 320 square for both directions. The earlier videos use different framing. The thresholds for this study are 50 visible pixels and half the in-frame silhouette, with clipping disallowed. Each clip has 49 observations including the endpoint.

| Delivery | Minimum visible pixels from right | Minimum from left | Failed samples from right | Failed samples from left |
|---|---:|---:|---:|---:|
| Owl | 6 | 103 | 16 | 0 |
| Revised owl | 11 | 101 | 13 | 0 |
| Penguin | 194 | 263 | 0 | 0 |
| Revised penguin | 206 | 265 | 0 | 0 |

At 0.625 s the revised owl's baton occupied only 18 pixels in the right-hand view. The tip covered five and the ferrule two. Most of the apparent shortening therefore came from the viewing angle. The two artists used different meshes for the named baton. Compare each asset with itself across views. The counts cannot establish which character looks better.

Both owl generators now pass the mesh names, clip name and metal factor to the SDK. Running them again produced byte-identical submissions. The original scripts at 256df04 edited the GLB after encoding. The recorded authoring measurements still reflect those original scripts. Loading the saved JSON instead of rerunning the procedural generators changes 64 negative zeros to positive zeros in each binary, so the hashes differ.

## Timing the visibility audit

Run `node --import tsx benchmarks/encore/timing.mjs` after building the rigid runtime. This checks every result against the saved visibility reports and times the full SDK call, including GLB decode and animation sampling. Input bytes and the compiled WebAssembly module are prepared before timing. Each entry below is the median of three sequential calls after one warmup. The two versions ran on the same Mac with other work in progress. Treat these as local timings.

| Revised asset | Runtime | 556324c, ms | Shared geometry, ms |
|---|---|---:|---:|
| Owl | Native Rust | 622 | 83 |
| Owl | WebAssembly | 957 | 111 |
| Penguin | Native Rust | 565 | 255 |
| Penguin | WebAssembly | 896 | 368 |

Both revised clips use two cameras and 49 times. Rigid views now share a single mesh table. Rust discards potential blockers whose projected bounding boxes cannot overlap the selected region. Deforming meshes share the mesh table across cameras at the same instant only. These measurements cover visibility analysis, excluding authoring and final frame rendering.

[Repeat study](repeat/README.md) · [Original offline review](review.html)

Run `node benchmarks/encore/review.mjs` after scoring and recording the paired movies to package a standalone HTML review with frame stepping, playback speed, revisions and token counts. The original movies use a 278 mm span. The separate visibility audit uses 340 mm.
