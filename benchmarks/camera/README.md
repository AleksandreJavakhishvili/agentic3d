# Retro camera delivery

**Blender won both visual comparisons and used fewer tokens in both pairs.** Four fresh agents received the same [brief](brief.txt), then a [surprise revision](revision.txt). Each artist inspected two initial images and one revision. Two blind agent reviewers saw opposite presentation orders and both picked Blender at both stages in both pairs. They cited smoother edges, more convincing lens depth, metallic reflections and contact shadows. The second native revision has a visibly uneven boundary below the gold.

| Pair and stage | Agentic3D 53a1400 | Blender 4.5.3 LTS |
|---|---|---|
| 1 initial | ![Native camera](agentic3d-1/first.png) | ![Cycles camera](blender-1/first.png) |
| 1 revised | ![Native gold](agentic3d-1/revised.png) | ![Cycles gold](blender-1/revised.png) |
| 2 initial | ![Native camera](agentic3d-2/first.png) | ![Cycles camera](blender-2/first.png) |
| 2 revised | ![Native gold](agentic3d-2/revised.png) | ![Cycles gold](blender-2/revised.png) |

## Effort and correctness

[Session counts](results.json) cover creation, refinement, inspection, retries and delivery. All artists ran concurrently on one Mac with the same model at medium effort, four minutes for creation and two for revision. Elapsed time sums the two active turns. Each used 512×512 CPU rendering with 32 samples. The [native instructions](agentic3d.txt) supplied assembly syntax and a local example with paired sampling and studio filtering. The [Blender instructions](blender.txt) supplied a Python launcher and required Cycles denoising. Each chose lighting and design. Sample count alone does not equate compute cost.

| Artist | Seconds | Total tokens including cached | Uncached input | Output | Calls | Revision geometry |
|---|---:|---:|---:|---:|---:|---|
| Agentic3D 1 | 158.891 | 324,484 | 12,322 | 5,532 | 17 | Body changed |
| Blender 1 | 135.180 | 186,371 | 9,369 | 4,749 | 10 | Preserved after sorting |
| Blender 2 | 140.208 | 172,591 | 10,053 | 5,229 | 9 | Preserved |
| Agentic3D 2 | 131.434 | 425,376 | 24,915 | 4,691 | 13 | Preserved |

All eight GLBs passed validation without warnings. All renders were inspected within the deadlines. Neither workflow needed human edits. Total tokens were 749,860 versus 358,962. Charging all attempts to deliveries that preserved geometry gives 749,860 versus 179,481 tokens per success in this small sample. Financial cost is unknown.

- The strict stream audit flagged both first revisions. The first native artist split one body mesh to create the upper plate. That violates the geometry requirement. The first Blender export reordered triangles on four lens pieces. All positions, triangles and winding matched after canonical ordering.
- The [finish check](finish.mjs) matches oriented triangles in world coordinates, then checks for exactly one blue-to-gold change and two new vertically aligned meshes with matching base color, metalness and roughness. Both Blender runs and the second native run passed. Appearance and corner placement still need visual review.
- Both native sources reproduced all PNG and GLB hashes and restored the first scene. All four saved Blender scenes reopened with unchanged light and camera checks and rerendered at zero RGB error. Rebuilding from the Python scripts in clean folders produced 0.006–0.010 RGB RMSE on the 8-bit scale. The original Blender projects remain local. The scripts here use relative output paths.

Both native artists hit outline errors. Large Python command arguments can repeat scene data on failure. A separate invalid-profile test on the second camera reduced Python stderr from 44,463 bytes to 826 with stdin. This measures one failure transcript. Full-session savings remain untested. The updated native error names the shape and problem coordinates.

## Reproduction

From studio with dependencies installed, build the release CLI with web-export and metal features. Use AGENTIC3D_REPLAY with an absolute path to the original executable for historical hashes.

```sh
node benchmarks/camera/replay.mjs
RETRY_CAMERA=1 python3 benchmarks/rover/retry.py native-agent/target/release/agentic3d
node benchmarks/rover/audit.mjs benchmarks/camera/results.json
```

The last command intentionally exits nonzero on the two strict failures. For fresh trials, set BLENDER to the absolute executable and run `sh benchmarks/songbird/setup.sh`. Use the printed order, substitute each directory for HOME and append the tool instructions. Follow up with the revision only after completion. Supply four engine, directory and private session-log triples to `node benchmarks/songbird/check.mjs`. Run `node benchmarks/camera/finish.mjs DIRECTORY` on each workspace with both GLBs.

For Blender reconstruction copy each pair's Python files to its own empty Blender workspace, then run `./studio make.py` and `./studio revised.py` there. Run `python3 benchmarks/camera/reopen.py DIR1 DIR2` from studio with BLENDER set.

## Follow-up on native authoring

The native CLI now emits a Python client via `init python`. The [client check](client.py) rebuilt the 261-part and 263-part scenes from pair 2 with the helper, including implicit rounded dimensions. The PNG and GLB hashes matched both archived deliveries. The same malformed profile returned a 99-byte diagnostic without advancing the revision. Run `python3 benchmarks/camera/client.py native-agent/target/release/agentic3d` with the updated binary. None of the timed artists had this client.

The second native camera has overlapping rounded shells. The upper deck extends just 0.1 mm beyond the chassis on either side. Its lower bevel intersects the chassis above the intended trim line. Changing the deck finish made this boundary conspicuous. A surface distance of zero alone cannot distinguish this intersection from a flush fit.

Run `node benchmarks/camera/contact.mjs` with the updated native release. The read-only surface check finds crossing triangles 225 and 223 for the two named shells on both finishes. Temporarily moving the deck clear returns separate and leaves the committed scene intact.
