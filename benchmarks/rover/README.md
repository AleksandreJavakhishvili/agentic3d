# Create and revise a moon rover

Two fresh pairs built a toy from the [same brief](brief.txt) and received a [surprise revision](revision.txt) after delivery. Both blind agent reviewers chose Blender in both pairs for studio lighting, smooth surfaces and tire and hub detail. They noted the deeper cobalt on the Agentic3D rovers. They differed on the second pair's stripe placement. Each reviewer saw both stages without labels, with reversed ordering between reviewers.

| Stage | Agentic3D | Blender 4.5.3 |
|---|---|---|
| First 1 | ![Native 1](agentic3d-1/first.png) | ![Cycles 1](blender-1/first.png) |
| Revised 1 | ![Native revision 1](agentic3d-1/revised.png) | ![Cycles revision 1](blender-1/revised.png) |
| First 2 | ![Native 2](agentic3d-2/first.png) | ![Cycles 2](blender-2/first.png) |
| Revised 2 | ![Native revision 2](agentic3d-2/revised.png) | ![Cycles revision 2](blender-2/revised.png) |

## Session cost

[Two-turn measurements](results.json) include cached input, inspections, refinements and failures. All artists used the same model and medium reasoning. They ran concurrently, with four minutes for creation and two for revision. Times sum active turns. No human repairs. No billing data.

| Artist | Seconds | Total tokens | Uncached input | Output | Calls | Original meshes retained |
|---|---:|---:|---:|---:|---:|---:|
| Agentic3D 1 | 108.943 | 312,276 | 19,435 | 3,847 | 11 | 153/153 |
| Blender 1 | 139.730 | 180,576 | 8,923 | 4,890 | 10 | 70/70 |
| Agentic3D 2 | 98.063 | 149,702 | 8,676 | 3,601 | 8 | 156/156 |
| Blender 2 | 135.884 | 176,239 | 9,317 | 4,730 | 10 | 184/184 |

Agentic3D took 24.9% less active time in aggregate and used 29.5% more total tokens. Output tokens were 22.6% lower. The first native artist supplied qualified shape names such as `shapes.rubber`. Python printed the entire command on failure, yielding a 7,031-token tool result and carrying extra input into later calls. The launch instructions contributed by referring to shapes.NAME. We retained the failure and the original wording. The second artist needed no retry. Both native artists built stripes with over 60 individual pieces. Blender 1 used a texture and Blender 2 added two meshes.

The Rust build was 44b97a7, CPU paired studio at 32 samples. Cycles used CPU denoising with 48 and 80 samples. Artists chose lights and cameras. These timings describe full creative sessions with different visual outcomes. They cannot isolate renderer speed or the impact of the latest filter.

## Qualified asset replay

Run `node benchmarks/rover/keys.mjs` with the current release CLI. The script prefixes every procedural reference in each initial scene with `shapes.` to exercise the failure above. Both requests failed with f0e86a7. Both now succeed in one call (93 and 101 references). The check compares reopened scenes, GLBs and 128 px four-sample PNGs against direct keys on the same build. It also repeats the references in an edit and verifies undo. This removes one known cause of a retry. The timed trial and token totals above remain historical.

## Verification

All eight GLBs passed the glTF validator without warnings or errors. The audit requires nonempty 512 px images, final image inspection, source files, deadlines, valid meshes, a changed PNG and retention of all original world-space triangle streams. Original and revised Blender files reopened with matching camera transforms, orthographic scale, light transforms, energies and colors. Both native projects reopened from JSON, reproduced both PNG and GLB hashes and restored their initial scenes. The geometry check ignores materials and does not prove physical contact. Reviewers assessed appearance in the PNGs.

Build the native release binary and install npm dependencies. Run from the repository root.

The PNG hashes use the historical studio filter. Build f0e86a7 in a separate checkout and use its release executable for these replays. The [backdrop study](../backdrop/README.md) shows the later rendering changes.

```sh
export AGENTIC3D_REPLAY=/absolute/path/to/f0e86a7/agentic3d
node benchmarks/rover/audit.mjs
node benchmarks/rover/replay.mjs
python3 benchmarks/rover/retry.py native-agent/target/release/agentic3d
```

The retry test uses the updated Rust diagnostic on a deliberately invalid version of the first native rover. In the local release test, Python stderr fell from 27,867 to 804 bytes by passing JSON on stdin. This is a failure transcript measurement. It does not change the recorded session totals.

For fresh sessions follow the [songbird setup](../songbird/README.md#reproduce) with this directory's brief, revision and [native instructions](agentic3d.txt), plus the original [Blender instructions](../songbird/blender.txt). Use the same checker on private session logs. The checked-in audit reads the published measurements. For Blender reconstruction run each pair's make.py then revise.py with the launcher in a fresh directory. The first Blender revision script uses the working directory in place of its original absolute path. The native JSON is authoritative for replay.
