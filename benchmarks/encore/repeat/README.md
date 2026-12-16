# Encore repeat · same task with a specified camera

[Open the offline player](review.html) · [First delivery](playback.mp4) · [Revision](playback-edit.mp4) · [Previous study](../README.md)

![Revision at half a second](preview-edit.png)

## Result

Both blind reviewers preferred the Agentic3D penguin for original polish, gesture readability, revision fidelity and overall delivery. They cited the tilted hat, silhouette, head dips and varied free-hand poses. They saw a clearer reduction in the second stroke on the revised penguin. Both tools met the numeric stroke target. The reviewers saw six sampled poses per stage in opposite candidate orders without labels. Their choices do not measure continuous playback smoothness.

Both reviewers in the first study preferred the Blender penguin overall. The penguin design won in both studies, created with a different tool each time. The result could reflect character choice as well as execution. A stronger control would animate the same supplied mesh and compare the resulting motion blind. The common player isolates delivery from the tools' own renderers.

## Agent work

| Stage | Agentic3D seconds | Blender seconds | Agentic3D tokens | Blender tokens |
|---|---:|---:|---:|---:|
| Design and animate | 225.126 | 254.667 | 385,251 | 389,262 |
| Revision | 77.202 | 55.541 | 166,733 | 133,771 |
| Total | 302.328 | 310.208 | 551,984 | 523,033 |

The agents used the same model. The [usage report](usage.json) includes cached inputs (508,309 and 483,959), uncached inputs (33,766 and 29,649) and outputs (9,909 and 9,425). At example weights of 1 per million uncached input, 0.1 cached input and 5 output, totals are 0.13414 and 0.12517 units. Actual charges are unknown. Time sums individual artist sessions and excludes coordination, engineering and independent review. Tasks overlapped on one host with development work, so the 7.88 second difference is weak evidence. Total token use rose for both tools compared with the earlier study. We have no demonstrated savings from the starter.

## Delivery

| Clip | GLB bytes | Stroke 1 mm | Stroke 2 mm | Ratio | Minimum visible baton pixels | Restart velocity change mm/s |
|---|---:|---:|---:|---:|---:|---:|
| [Agentic3D](agentic3d/result.glb) | 228,380 | 120.07 | 79.12 | 65.9% | 197 | 27.12 |
| [Blender](blender/result.glb) | 2,620,852 | 153.18 | 109.95 | 71.8% | 140 | 134.83 |
| [Agentic3D edit](agentic3d-edit/result.glb) | 229,480 | 120.07 | 64.19 | 53.5% | 197 | 26.14 |
| [Blender edit](blender-edit/result.glb) | 2,589,336 | 153.52 | 82.95 | 54.0% | 146 | 138.30 |

The [independent player](scores.json) found zero validator errors or warnings and no shoe drift in any delivery. Each has one two-second clip and a sampled restart gap below 0.00001 mm. The restart metric compares incoming and outgoing displacement vectors over 1/96 second across all vertices. It depends on acceleration, part sizes and the motion itself. Stroke height tracks the point on the named baton with greatest total path length. Mesh detail and material boundaries differ. Neither byte count nor projected area alone measures artistic quality.

[Visibility results](visibility.json) match between native Rust and WebAssembly. All four deliveries passed the specified camera at 49 samples, including both endpoints, with at least 50 pixels, 50% coverage and no clipping. The second camera is exploratory and excluded from scoring.

## Protocol

Two fresh artists received the [creation brief](../brief.txt), then two other fresh artists received their respective source directories and the [revision](../revision.txt). Both stages included this instruction for both tools.

> Review camera in glTF metres at [0.48,0.42,1.1] aiming at [0,0.107,0], square orthographic span 0.34 m. Keep the baton readable throughout.

The initial Agentic3D prompt included the output of `npm run -s brief -- --motion benchmarks/encore/repeat/agentic3d/generate.ts`. The Blender prompt included the background executable invocation. The underlying Agentic3D checkout started at 556324c. The visibility optimization landed in the working tree during creation. Scoring used the same optimized build for all four assets. The original study used a tighter player framing and omitted the camera instruction. These differences and the independently generated assets prevent attributing the result to one engine change.

Run from studio after building both rigid runtimes. Chrome and ffmpeg are required for videos. Recreate usage from the four private task logs with the calculator described in the previous study.

```sh
node --import tsx benchmarks/encore/score.mjs --repeat
node --import tsx benchmarks/encore/visibility.mjs --repeat
node benchmarks/encore/view.mjs --repeat
node benchmarks/encore/view.mjs --repeat --edit
node benchmarks/encore/review.mjs --repeat
(cd benchmarks/encore/repeat && sh ../blind.sh "$(mktemp -d)")
```
