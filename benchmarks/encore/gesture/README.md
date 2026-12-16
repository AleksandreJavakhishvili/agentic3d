# Revising the same gesture

[Watch matched playback](playback.mp4) · [Measurements](scores.json) · [Agent usage](usage.json) · [Brief](brief.txt)

![Same character, same player, original metal settings restored](playback.gif)

Two fresh agents revised the [same penguin](../repeat/agentic3d/result.glb) from the repeat study. Both met the motion target. The first Agentic3D export changed two metal finishes. Its source scene omitted the original generator's GLB export options. Blender preserved those factors through import. The video uses a [separate re-export](matched.glb) with the original settings restored. Neither agent's output was replaced.

| First delivery | Agentic3D | Blender |
|---|---:|---:|
| Agent seconds | 56.34 | 121.831 |
| Total tokens including cache | 109,931 | 193,028 |
| Uncached input | 10,165 | 12,137 |
| Output | 1,926 | 2,920 |
| Tool calls | 6 | 10 |
| Second beat as a share of first | 53.9998% | 54.0011% |
| Changed metallic factors | gold, bronze | none |
| Bytes | [228,444](agentic3d/result.glb) | [1,163,100](blender/result.glb) |

For this one edit Agentic3D used 43% fewer total tokens and 54% less artist time. The agents ran concurrently on one machine. The totals exclude setup, tool development, independent checks and the correction. Actual bills are unknown. The Agentic3D launcher pointed directly at fitExcursion and gave the native JSON. The Blender launcher provided an imported, baked project at 60 fps. Both received the same creative brief. This favors Agentic3D on a task specifically addressed by the new command. It measures neither native renderer quality nor end-to-end production savings.

The independent Three.js player measured vertical travel at 240 Hz from the transformed local bounds center. The original second stroke was 65.78% of the first. At 60 Hz the checker compared precise world bounds for all 126 named meshes through the first beat and final pose, and all unaffected meshes throughout. The largest difference was under 0.0001 mm. Bounds do not prove identical topology or continuous motion. The material check compares named metallic factors only. No blind preference test was run for this pair.

## Follow-up after the timed trial

The [handoff regression](handoff.mts) adds the original GLB settings to the source scene before serialization. With the updated engine the motion edit reads the reopened scene and reproduces the corrected GLB byte for byte. This check is outside the timed trial and leaves both recorded attempts intact.

## Reproduce from the repository root

Use Blender 4.5.3 for the benchmark only. The import creates source.blend locally. The final check uses the shared player and FFmpeg. Pass --no-movie for measurements only.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
d=benchmarks/encore/gesture
node --import tsx "$d/agentic3d/generate.mts"
blender -b --factory-startup --python-exit-code 1 -P "$d/import.py"
blender -b --factory-startup "$d/source.blend" --python-exit-code 1 -P "$d/blender/generate.py"
node --import tsx "$d/match.mts"
node "$d/check.mjs"
node --import tsx "$d/handoff.mts"
```
