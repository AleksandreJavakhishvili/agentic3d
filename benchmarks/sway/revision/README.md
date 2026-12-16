# Sway revision · change squat depth

![Revised left squat shown by one player, Agentic3D left and Blender right](preview.png)

Two fresh agents received editable copies of their respective [original deliveries](../README.md) and one [revision brief](brief.txt). The left squat had to descend 12 mm farther and the right squat 12 mm less, with revised lateral travel. Both artists had to verify their exported animation at 240 Hz or higher. Their tasks ran concurrently with the same model. The Agentic3D launch instructions included an SDK call for joint verification. The Blender instructions identified the executable and unit convention. Neither artist received the other solution.

| Revision only | Agentic3D | Blender 4.5.3 |
|---|---:|---:|
| Agent time in seconds | 61.945 | 75.062 |
| Tool calls | 7 | 5 |
| Uncached input tokens | 11,002 | 19,327 |
| Cached input tokens | 116,805 | 74,307 |
| Output tokens | 2,151 | 2,931 |
| Total tokens | 129,958 | 96,565 |
| Illustrative units with observed caching | 0.03344 | 0.04141 |
| Illustrative units with equal cache share | 0.03929 | 0.03556 |
| Peak leg endpoint error in mm | 0.077979 | 0.077754 |
| Foot drift and loop closure error in mm | 0 | 0 |

Both passed the same [independent player checks](scores.json) over 481 times. The [Agentic3D agent](agentic3d/generate.mjs) used the Rust verifier and also checked body and head tracks. The [Blender agent](blender/generate.py) wrote its own playback checks and sampled at 480 Hz. The independent player uses 240 Hz for both.

Across initial delivery and revision, the summed agent times were 130.408 s for Agentic3D and 136.145 s for Blender. Total tokens were 253,227 and 182,847 respectively. At the illustrative rates of 1, 0.1 and 5 units per million uncached input, cached input and output tokens, these two stages sum to 0.07394 and 0.07513 units. The [revision counters](usage.json) show that the cost ranking changes with cache assumptions. These are illustrative weights. A single pair, different launch hints and artist verification methods prevent attributing the time difference to the new verifier. Costs exclude engine development, benchmark setup, independent scoring and video production.

## Reproduction

From studio, run the following to check the archived results and generate the video.

```sh
node benchmarks/sway/score.mjs --revision
node benchmarks/sway/view.mjs --revision /tmp/revised.mp4
```

To repeat artist scripts, use a disposable checkout. From `revision/agentic3d` copy `../../agentic3d/result.json` to `start.json` and run `AGENTIC3D_HOME=$(mktemp -d) node --import tsx generate.mjs`. From `revision/blender`, copy the editable file produced by the original Blender script to `start.blend` and run `blender -b --factory-startup start.blend --python-exit-code 1 -P generate.py`. The scripts write over their own results. The binary Blender workspaces stay local.
