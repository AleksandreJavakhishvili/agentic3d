# Shorten the second stroke

[Watch the comparison](playback.mp4) · [Original GLB](original.glb) · [Revision GLB](short.glb) · [Measurements](scores.json)

![Two versions of the linkage at 1.5 seconds](preview.png)

The carriage travels 110 mm in the first second in both clips. In the second second the revision reduces travel to 66 mm. The same fitting and verification tools used for the [robot](../sway/repeat/README.md) solve the linkage and check the exported motion.

Across 49 source times the largest error was under 0.000007 mm. The checks preserve all first-second poses, scale second-second travel for the carriage, pointer and slider, and preserve carriage orientation and size throughout. A deliberately incorrect unchanged-pointer requirement failed at 23 times with a peak difference of 44 mm at 1.5 seconds. These are sampled kinematic checks. They do not establish forces, motor feasibility or continuous clearance.

From the studio directory with dependencies and the rigid runtime built, run

```sh
AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/feeder/run.mjs
```

Append `--no-movie` to skip video and preview regeneration.

## Fresh agent comparison

[Watch the first stroke](trial/playback.mp4) · [Brief](trial/brief.txt) · [Measurements](trial/scores.json)

![Original and revised strokes at half a second](trial/preview.png)

Two isolated agents received the same brief except for the output directory. They shortened the **first** stroke to 77 mm and kept the second at 110 mm. Both received the editable scene and original GLB. The first agent used the SDK at 2952a30. The second had access to `fitExcursionGlb` and its SDK example. It used the new method directly. Both generated identical scene and GLB bytes.

| Measurement | [First](trial/usage.json) | [Repeat](repeat/usage.json) |
|---|---:|---:|
| Agent elapsed seconds | 51.49 | 63.67 |
| Tool calls | 6 | 7 |
| Cached input | 115,473 | 141,794 |
| Uncached input | 15,032 | 16,513 |
| Output | 1,619 | 2,070 |
| Total tokens | 132,124 | 160,377 |
| Warm generator median ms | 74.5 | 51.8 |

The repeat used 21.4% more tokens and took 23.7% longer. It also checked the saved scene separately. One pair cannot establish a typical cost. The generator measurement runs each script 12 times after warmup, alternating order in one process. The scripts differ in verification work. The first checks carriage orientation on both clips' key grids, the repeat at source keys. Neither this timing nor the agent session isolates the effect of a single API change.

The independent [Three.js check](check.mjs) validates both files at 720 Hz including endpoints. It checks joint gaps, carriage orientation, hinge height and fixed parts, plus corresponding vertices for the carriage and pointer at original keys, every part at second-stroke keys and loop closure. Maximum joint error was 0.00875 mm or less. Minimum hinge height was 36.68 mm. These measurements cover sampled playback only.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
for run in trial repeat; do
  node --import tsx benchmarks/feeder/$run/generate.mjs
  node benchmarks/feeder/check.mjs "$run"
done
node --import tsx benchmarks/feeder/time.mjs
```
