# Wind-up songbird · creation and revision

Four fresh agents designed an original toy from the [same brief](brief.txt). Each then received an [unannounced wing revision](revision.txt). Two blind AI reviewers preferred Blender in **both pairs at both stages**. Agentic3D finished sooner in both pairs. The time advantage came with a visible quality gap.

| Stage | Agentic3D | Blender 4.5.3 LTS |
|---|---|---|
| 1 · Initial | ![Native 1](agentic3d-1/first.png) | ![Cycles 1](blender-1/first.png) |
| 1 · Revised | ![Native 1 red wings](agentic3d-1/revised.png) | ![Cycles 1 red wings](blender-1/revised.png) |
| 2 · Initial | ![Native 2](agentic3d-2/first.png) | ![Cycles 2](blender-2/first.png) |
| 2 · Revised | ![Native 2 red wings](agentic3d-2/revised.png) | ![Cycles 2 red wings](blender-2/revised.png) |

## What the reviewers saw

Both reviewers received the eight unlabeled PNGs in opposite within-pair order. They judged the complete toy, face, feet, layered wings, key openings, materials, lighting and fidelity to the change. Both chose Blender for smoother enamel, brass reflections and studio polish. They noted Agentic3D's richer cherry color, grainy surfaces, extra marks on the wings and a visibly segmented second key. One flagged the second Blender design's repurposing of three gold details as a deviation from a strictly additive edit. The images show cream dots but do not establish true inlay depth.

## Full artist sessions

[Recorded counts](results.json) include discovery, retries, image inspection and revision. Elapsed time sums the two active turns. Both pairs ran concurrently on one Mac. The agents ran the same model at medium effort. The tool-specific instructions provided an [Agentic3D syntax example](agentic3d.txt) and a [background Blender launcher](blender.txt). The native build was dbac9a3 with CPU paired sampling and smooth denoising at 32 samples. Cycles used CPU denoising at 40 and 48 samples. Each artist chose framing and lights. This measures creative workflows at different quality levels, with no equal-quality renderer speed claim.

| Artist | Seconds | Total tokens | Uncached input | Output | Tool calls |
|---|---:|---:|---:|---:|---:|
| Agentic3D 1 | 122.935 | 204,029 | 10,134 | 4,209 | 11 |
| Blender 1 | 133.706 | 203,680 | 8,734 | 4,696 | 12 |
| Agentic3D 2 | 135.636 | 251,303 | 13,314 | 4,266 | 12 |
| Blender 2 | 177.981 | 262,026 | 10,475 | 6,126 | 15 |

With just two runs per tool, Agentic3D averaged 17.0% less elapsed time and 21.7% fewer output tokens. It used 22.1% more uncached input. Total tokens including cached context were within 2.3% on average. Billing is unknown. Setup, judging and engineering work are excluded. The refinement allowance was instructed but not enforced.

All eight 512×512 images were inspected by their artists within the time limits. All eight GLBs loaded and passed glTF validation without warnings or errors. The Blender GLBs omit the ground. The Agentic3D exports include it. The GLB check on matching bounds and vertex index counts is a coarse preservation signal. It does not certify geometry, physical contact or material correctness. All four Blender sources reopened with matching camera and light measurements between stages per artist. Both saved Agentic3D projects replayed the first and revised PNG and GLB bytes exactly and restored the original editable design. Scripts and images are included here. Local binary files can be regenerated.

## Follow-up · hollow geometry

Both Agentic3D artists tried a lathe and switched to segmented keys because automatic caps filled the openings. The native engine and SDK now accept `closed:true` on lathe profiles. The [follow-up](loops.mjs) replaces each pair of segmented loops with two instances of one continuous hollow mesh. It uses the same rendering settings and checks the GLB plus a repeat export of all three bundle files. [Part counts](loops.json) fell from 152 to 74 and 154 to 60. This change addresses the key geometry. The render grain remains. These follow-ups were excluded from the blind review and timed results.

| Revised 1 with hollow loops | Revised 2 with hollow loops |
|---|---|
| ![Key 1](agentic3d-1/hollow.png) | ![Key 2](agentic3d-2/hollow.png) |

## Reproduce

Build the release CLI in native-agent. Run from studio with the absolute Blender path in BLENDER.

```sh
sh benchmarks/songbird/setup.sh
node benchmarks/songbird/replay.mjs
node benchmarks/songbird/loops.mjs
```

The setup script creates four isolated directories. For a new timed trial, replace HOME in the brief with each directory, append the matching launch instructions, and send the revision after the first response. Keep the resulting session logs private. Pass the four engine, directory and log triples in setup order to `node benchmarks/songbird/check.mjs`. The script records file hashes and cumulative usage for two turns.

To reconstruct the Blender files, copy each artist's Python scripts to a fresh Blender workspace and run `./studio make.py` followed by `./studio revised.py` for pair 1 or `./studio revise.py` for pair 2. Check each saved scene with `"$BLENDER" -b --factory-startup --disable-autoexec FILE.blend --python-exit-code 1 --python benchmarks/songbird/reopen.py` from studio. The Agentic3D replay uses the committed JSON directly, preserving signed zero in transform data.
