# Sampling matte reflections

The native `paired` mode uses the same camera sequence and first glass split as `split`. When choosing a glossy or diffuse reflection on matte material, it rescales the choice within the selected interval to get a uniform directional coordinate. This saves one random draw and lets an aligned pair of Sobol coordinates describe a direction. The default stays unchanged.

| Split | Paired |
|---|---|
| ![Split](split.png) | ![Paired](paired.png) |

Character frame 15, seed 38. Differences are subtle. Each run covers 31 unfiltered 320×240 frames at 16 samples per pixel against a separate 512-sample CPU split reference with seed 7431. Percentages show the reduction in RGB RMSE over all frames. Temporal error measures changes in the residual between successive frames.

| Scene | Seed 38 | Seed 89 | Temporal reduction range |
|---|---:|---:|---:|
| Character CPU | [5.96%](hop-38.json) | [5.49%](hop-89.json) | 0.67–1.03% |
| Lamp CPU | [2.76%](lamp-38.json) | [2.47%](lamp-89.json) | 0.42–0.43% |
| Orbit CPU | [4.86%](orbit-38.json) | [4.69%](orbit-89.json) | 0.57–0.93% |
| Orbit Metal | [4.86%](metal-38.json) | [4.71%](metal-89.json) | 0.52–0.96% |

On seed 89 the small brass weight had 0.43% higher error on CPU and 0.64% higher on Metal. The reference also has noise. These scenes do not establish a general preference or a speedup.

[Separate CPU timing](time.json) alternated order over 30 character frame pairs after warmup. Median CLI wall time including PNG output was 100.4 ms for split and 99.7 ms for paired. The median within-pair change was −2.2 ms.

Run from studio on macOS with Metal support. Omit the Metal run and feature elsewhere.

```sh
(cd native-agent && CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 cargo build --release --locked --features web-export,metal)
export COMPARE_SAMPLERS=1 SAMPLES=16
for SEED in 38 89; do
  export SEED
  node benchmarks/hop/sequence.mjs .local/hop-frames raw
  LAMP=1 node benchmarks/hop/sequence.mjs .local/hop-frames raw
  ORBIT=1 node benchmarks/hop/sequence.mjs .local/hop-frames raw
  ORBIT=1 BACKEND=metal node benchmarks/hop/sequence.mjs .local/hop-frames raw
done
node benchmarks/smooth/time.mjs
```
