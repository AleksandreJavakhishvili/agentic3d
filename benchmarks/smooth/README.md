# Low-sample matte previews

The native `smooth` setting adds a final pass to `diffuse` at 2–16 samples. It combines adjacent samples after the wider passes, weighting by color difference and estimated noise. Different materials and sharply different normals cannot mix. A depth cutoff protects separate surfaces except on the continuous analytic floor. The pass leaves mixed coverage, stable pixels and specular centers alone. It can soften fine shading.

| Diffuse | Smooth |
|---|---|
| ![Character with diffuse](hop-diffuse.png) | ![Character with smooth](hop-smooth.png) |
| ![Lamp with diffuse](lamp-diffuse.png) | ![Lamp with smooth](lamp-smooth.png) |

Two independent AI reviewers saw these middle frames with the labels hidden and the order reversed for the second reviewer. Both slightly preferred smooth on the character and rated the lamp a tie. One preferred the original texture on the character. Visible grain remains.

## Image measurements

Each row compares 31 frames at 320 × 240 and 16 split samples per pixel to unfiltered 512-sample CPU frames with seed 7431. Arrows show diffuse to smooth. Lower is better.

| Scene and seed | RGB RMSE | Edge RMSE | Temporal RMSE | Large errors off edges |
|---|---:|---:|---:|---:|
| [Hop 37](hop-37.json) | 5.297 → 4.771 | 9.474 → 9.242 | 2.821 → 2.695 | 889 → 648 |
| [Hop 89](hop-89.json) | 5.294 → 4.773 | 9.385 → 9.160 | 2.810 → 2.685 | 893 → 614 |
| [Lamp 37](lamp-37.json) | 2.437 → 2.403 | 9.325 → 9.320 | 1.898 → 1.874 | 117 → 115 |
| [Lamp 89](lamp-89.json) | 2.444 → 2.410 | 9.543 → 9.519 | 1.877 → 1.854 | 86 → 86 |
| [Orbit CPU 89](orbit-cpu.json) | 4.993 → 4.585 | 10.467 → 10.378 | 4.284 → 4.100 | 722 → 607 |
| [Orbit Metal 89](orbit-metal.json) | 4.994 → 4.585 | 10.482 → 10.393 | 4.282 → 4.098 | 701 → 580 |

The edge mask uses reference channel changes above 32 against the pixel to the left or above. Large errors count remaining pixels with RGB RMS error over 32 on the 0–255 scale. Temporal error measures consecutive differences in the residual image. It includes motion. The orbit checks also hash the inner glass and brass disks. Within each backend the two filters produced identical bytes in those disks. The references have finite sampling noise.

## Runtime and reproduction

Some image measurements ran alongside builds and tests. Use the [separate timing run](timing.json) for speed. After one warm-up pair, 30 CPU frame pairs alternated filter order. Median end-to-end CLI time was 94.39 ms for diffuse and 96.90 ms for smooth. Median within-pair overhead was 1.28 ms. These local results include file writes.

Run from the studio root on a Mac with Metal. Use a new output directory when changing the reference tracer. Seed 37 ran diffuse first, seed 89 smooth first except on Metal.

```sh
(cd native-agent && CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 cargo build --release --locked --features web-export,metal)
export SAMPLES=16
for lamp in 0 1; do
  LAMP=$lamp SEED=37 node benchmarks/hop/sequence.mjs .local/hop-frames diffuse smooth
  LAMP=$lamp SEED=89 node benchmarks/hop/sequence.mjs .local/hop-frames smooth diffuse
done
ORBIT=1 SEED=89 node benchmarks/hop/sequence.mjs .local/hop-frames smooth diffuse
ORBIT=1 SEED=89 BACKEND=metal node benchmarks/hop/sequence.mjs .local/hop-frames diffuse smooth
node benchmarks/smooth/time.mjs
```
