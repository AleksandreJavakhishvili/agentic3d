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
