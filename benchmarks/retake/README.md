# Recovering an animated character delivery

Each agent inherited an editable Beacon hop with the render folder deleted. Revision 3 held the original animation and revision 4 changed the camera. The [first task](brief.txt) asked for the original bundle without saving. Both groups got a production note listing every required setting so the prior build could also reproduce the result. The [follow-up](revision.txt) required a shifted apex and rotation on the latest camera draft.

| Recovered delivery | Revised motion and camera |
|---|---|
| ![Original hop](original.png) | ![Shifted apex with a turn](revised.png) |

## Results

[Eight fresh sessions](results.json) ran in two rounds at medium effort. Each round used two agents per build. The prior build ran first in round one and second in round two. All eight projects passed without manual fixes.

| Median per project | 6c51a92 | With saved settings |
|---|---:|---:|
| Total tokens including cached input | 197,049.5 | 124,872.5 |
| Uncached input | 7,605.5 | 5,449 |
| Output | 1,273 | 904 |
| Studio calls | 11.5 | 7 |
| Active seconds | 53.46 | 49.09 |

Median total tokens fell 36.6% and median initial recovery tokens fell 57.1%. The updated agents took longer in round one and less time in round two. The pooled median fell 8.2%. The sample is small and measures one character workflow. Token counts do not establish billing savings.

All 16 bundles passed. PNG and GLB hashes matched across builds for each version of the animation. The visible grain in the 16-sample images remains. This test measures reproducibility and agent effort, with no improvement claimed in rendering quality. The new host records requests on save. It cannot reconstruct missing options for projects authored before that change.

## Reproduction

Use a native release binary built with web-export and Metal on macOS, keeping the release from 6c51a92 in a separate file. From the studio root run

```sh
AGENTIC3D_BASELINE=/absolute/path/to/6c51a92 node benchmarks/retake/setup.mjs
node benchmarks/retake/setup.mjs
```

Each command creates two independent directories. Substitute one directory for HOME per fresh medium-effort agent and send the initial brief. Run both agents per build concurrently. After they finish, record `wc -l < "$home/calls" > "$home/first-count"` before sending the follow-up in the same session. Check each pair using its local session logs.

```sh
node --import tsx benchmarks/hop/check.mjs --retake "$home1" "$log1" "$home2" "$log2"
```

The checker reads the saved scenes and delivery manifests, compares the reviewed images with exported PNGs, independently renders and exports from the source, checks 61 playback times per GLB, and undoes the motion edit on a database copy. It checks ten studio invocations and three minutes per task. Timings exclude the gap between tasks.
