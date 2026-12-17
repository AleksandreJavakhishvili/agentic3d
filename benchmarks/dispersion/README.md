# Progressive sampling for dispersive glass

At equal sample count, grouping the scattering choices of adjacent red, green and blue rays reduced colored noise in these two gemstone close-ups. Cameras and lens positions still use the original sampling sequence. The new sequence starts when the camera ray hits dispersive glass directly. Each group shares a scatter sequence while retaining the individual wavelength's index of refraction, path and probability of reflection.

| Metal, seed 42 | Previous, 48 samples | Updated, 48 samples | Previous, 510 samples |
|---|---|---|---|
| Ring | ![Previous ring](allegra-old-disp.png) | ![Updated ring](allegra-triplets.png) | ![Reference ring](allegra-reference.png) |
| Pendant | ![Previous pendant](openwork-old-disp.png) | ![Updated pendant](openwork-triplets.png) | ![Reference pendant](openwork-reference.png) |

The [trial](study.mjs) uses 192 × 144 pixels, progressive sampling, filmic tone mapping and no filtering. Each backend has its own reference rendered by ccb629c with seed 419. Low-sample pairs share the same seeds (11, 42, 93), scene, lights, exposure and settings. Scores average the three per-image root mean square errors in 8-bit display levels. The [metrics](error.mjs) separate chroma by subtracting each pixel's mean RGB error and measure luma with Rec. 709 coefficients.

| Backend | Scene | RGB before → after | Luma before → after | Chroma before → after |
|---|---|---:|---:|---:|
| CPU | Ring | 18.10 → 16.15 | 13.69 → 13.01 | 14.62 → 11.95 |
| Metal | Ring | 17.48 → 15.53 | 13.31 → 12.44 | 14.18 → 11.63 |
| CPU | Pendant | 13.78 → 9.90 | 8.63 → 7.83 | 11.53 → 6.81 |
| Metal | Pendant | 13.77 → 9.89 | 8.62 → 7.79 | 11.50 → 6.78 |

All three metrics improved in each of the [12 comparisons](results.json). The references have their own noise and the trials measure display error at equal sample counts. They do not establish a speed improvement. Both scenes use a three-band approximation. The [neutral window test](../../tests/tracer.test.ts) checks deterministic output across batches and the sample count for incomplete cycles.

## Full scenes

These Rust CLI renders use guided denoising at 96 samples and 640 × 480. Compare the [earlier ring](../absorption/allegra-volume.png) and [earlier pendant](../absorption/openwork-volume.png). Small colored speckles remain around the ring shadow. Rays that reach glass after bouncing off another surface still use the old sequence.

![Blue stones on a white band](allegra-volume.png)
![Gold pendant with teal stone](openwork-volume.png)

## Reproduction

From studio, install dependencies and build the Rust geometry addon. Prepare a second checkout of ccb629c with the same dependencies and addon. Set PRIOR to its studio directory. On Apple silicon with Metal available, run the commands below. For CPU only, remove metal in both places.

```sh
for backend in cpu metal; do
  node --import tsx benchmarks/dispersion/study.mjs /tmp/previous "$backend" "$PRIOR" reference
  node --import tsx benchmarks/dispersion/study.mjs /tmp/updated "$backend"
done
node benchmarks/dispersion/report.mjs /tmp/previous /tmp/updated cpu metal
cargo build --locked --manifest-path native-agent/Cargo.toml --release --features gpu
node benchmarks/absorption/pairs.mjs benchmarks/dispersion
```

The report fails if a mean RGB, luma or chroma error fails to decrease. The full-scene renders are separate from the measured close-ups.
