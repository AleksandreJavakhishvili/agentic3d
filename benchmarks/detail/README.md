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
| Random | 7.13 | 0.949 | 2.13 |
| [Paired](paired.png) | 6.40 | 0.955 | 2.74 |
| [Paired with diffuse](diffuse.png) | 1.78 | 0.885 | 1.12 |
| Paired with smooth | 1.78 | 0.885 | 1.13 |

[Means over four seeds](results.json) show cleaner previews and weaker pigment variation. Raw paired sampling retains more contrast but increases texture difference error. Use `{"preview":true,"denoise":false}` to inspect fine texture and increase samples for a final check. This is a fixed sample comparison on one material. Timing fields are diagnostic and include concurrent work.

## Reproduce

From studio, use a release build of aff98c4 as the first argument and 12a70b0 with matching features as the second for the historical request comparison. Use the latest binary for stereo.mjs.

```sh
uv run benchmarks/detail/request.py /path/to/previous native-agent/target/release/agentic3d
node benchmarks/detail/stereo.mjs
```

## Camera distance regression

| Backend | Previous distant view | Corrected distant view | Near vs far RMSE before → after | Channels changing by more than 8 before → after |
|---|---|---|---:|---:|
| CPU | ![Before](cpu-before.png) | ![After](cpu-after.png) | 7.308 → 0.051 | 4,912 → 0 |
| Metal | ![Before](metal-before.png) | ![After](metal-after.png) | 1.273 → 0.018 | 17 → 0 |

A high-sample reference revealed radial streaks that remained without pigment. Changing the number of mesh segments changed the streaks. Using the interpolated triangle position for secondary rays avoids subtracting large camera distances to recover a small surface offset. Existing renders can change at the pixel level across this fix.

The regression compares orthographic views at Y = −70 and −800 with identical framing, no pigment, 32 split samples and seed 7431. Moving the camera along its viewing direction should preserve shading. The test measures 41,784 RGB channels in the same paper annulus and requires RMSE below 0.5. It does not cover silhouette pixels or perspective views.

```sh
node benchmarks/detail/distance.mjs cpu
node benchmarks/detail/distance.mjs metal
```

Pass a path to a matching build of 12a70b0 after the backend to regenerate the before and after images. Metal requires a supported macOS build.
