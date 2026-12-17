# Preview cost and paper texture

The native CLI and MCP server accept `{"preview":true}`. This combines paired sampling and smooth reconstruction for a 320×240 preview at 16 samples per pixel. Explicit options override the preset.

## First call

[Measured with o200k_base](cost.json) against aff98c4, using a fresh workspace per binary. The shorter request produced exactly the same PNG on the default project. The baseline relies on the existing sample count default.

| Text | Previous | Current |
|---|---:|---:|
| Focused CLI help for render | 1,699 | 1,691 |
| Compact JSON arguments | 19 | 5 |
| Sum | 1,718 | 1,696 |

The first request saves 22 tokens including focused discovery. Later requests save 14 argument tokens if the agent already knows both forms. This counts serialized text, excluding command wrappers, replies, image inputs, reasoning and retries. It does not measure full agent sessions.

## Fine detail

| Default | Preview filter | Reference |
|---|---|---|
| ![Random](random.png) | ![Smooth](smooth.png) | ![512 samples](reference.png) |

The [stereo fixture](../../examples/stereo.json) has subtle pigment variation on its paper cones. We aimed the camera directly at one speaker and measured the annulus from radius 10 to 18 scene units, avoiding the metal cap and rim. All modes used the same resolution. Each candidate used 16 samples per pixel. Images show seed 38.

To isolate the texture, we rendered each case twice with the same seed, removing just the pigment grain for the second image. For texture gain we projected that RGB difference onto the corresponding difference in a separate 512-sample split reference pair. A gain of 1 matches the reference's signal amplitude. Noise in the reference and 8-bit rounding affect this estimate.

| Mode | Image RMSE | Texture gain | Texture difference RMSE |
|---|---:|---:|---:|
| Random | 7.27 | 0.945 | 2.18 |
| [Paired](paired.png) | 6.57 | 0.955 | 2.73 |
| [Paired with diffuse](diffuse.png) | 2.89 | 0.883 | 1.19 |
| Paired with smooth | 2.89 | 0.883 | 1.21 |

[Means over four seeds](results.json) show cleaner previews and weaker pigment variation. Raw paired sampling retains more contrast but increases texture difference error. Use `{"preview":true,"denoise":false}` to inspect fine texture and increase samples for a final check. This is a fixed sample comparison on one material. Timing fields are diagnostic and include concurrent work.

## Reproduce

From studio, use a release build of aff98c4 as the first argument and the current build with matching features as the second.

```sh
uv run benchmarks/detail/request.py /path/to/previous native-agent/target/release/agentic3d
node benchmarks/detail/stereo.mjs
```

The reference contains radial streaks. A control without pigment still showed streaks, and changing the diaphragm from 96 to 48 segments changed their placement. The matched subtraction helps isolate pigment, but this reference cannot establish correct surface shading.
