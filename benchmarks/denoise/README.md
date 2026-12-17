# Denoising experiment

The control uses the filter at 74771c7. All runs used the same comparison harness, CPU backend, five independent seeds and an unfiltered high-sample reference. Reports contain host information, hashes and individual trials. Scores measure RGB mean squared error in display space.

| Scene | Sampler | Control error | Revised error | Median time before / after (ms) |
| --- | --- | ---: | ---: | ---: |
| Allegra | progressive | 73.18 | 69.37 | 278 / 273 |
| Lamp | progressive | 28.99 | 28.33 | 45 / 46 |
| Round six | progressive | 37.11 | 36.03 | 364 / 375 |
| Carriage | random | 27.41 | 26.20 | 139 / 141 |
| Carriage | progressive | 22.68 | 21.56 | 149 / 158 |

A broader filter failed the thin-highlight test and raised character error to 38.91. Increasing the dark floor on both passes raised character error to 38.12. We rejected both. The selected filter gives adjacent dark samples more influence and limits mixing two pixels away. The unchanged HDR, color boundary and count tests passed. The carriage was reserved until after selecting the parameters. It becomes a known case for subsequent work.

Follow the [benchmark procedure](../../docs/BENCHMARK.md#check-a-renderer-change) for the [built-ins](select-both.json). The [character](select-custom.json) uses the same options plus `--scene benchmarks/pip/round6/agentic3d/scene.json`. The [carriage](select-carriage.json) uses `--scene examples/carriage.json --backend cpu --denoise --width 320 --height 240 --samples 32 --reference 384 --repeats 5 --sampler both`. The before files retain control trials. The character study uses thumbnail resolution and standard tone mapping. The scored full-size filmic render remains unchanged. These tests do not measure preference or establish a speedup.

## Full-size check

Run `node --import tsx benchmarks/denoise/review.ts` on a Metal-capable Mac. The script uses the scored round-six scene, original 64-sample PNG, a fresh 64-sample progressive render, and one common 1,024-sample unfiltered reference with random sampling at seed 65535. It writes a separate review page and PNG beside the repository. The [recorded pair](metal.json) reduced mean squared error from 5.83 to 5.00 (14.3%). This measures convergence to our own reference on one scene. The reference still has noise. Repeated Metal runs showed small numerical differences, so use one shared reference for the pair. No new blind preference result is implied.

## Guided native previews

The Rust CPU host accepts `"denoise":"guided"`. The shared tracer records the first primary hit and invalidates the guide when later samples disagree on the matte material or normal. Rust rejects neighbors across material, normal and depth boundaries for guided centers. The two passes widen their color tolerance at low sample counts. Other centers retain color-based weights. The guide buffer costs 20 bytes per pixel, about 40 MiB at 1920×1080.

| Existing filter, 4 samples | Guided, 4 samples | Reference, 384 samples |
|---|---|---|
| ![Existing Beacon Steps preview](beacon-steps-existing-1.png) | ![Guided Beacon Steps preview](beacon-steps-guided-1.png) | ![Reference Beacon Steps render](beacon-steps-reference.png) |

The [four-sample report](guided4.json) and [sixteen-sample report](guided16.json) compare three progressive seeds against a separate random reference at 256×192. Each pair below is existing → guided. Errors are mean squared differences in display RGB. Edge scores use reference pixels with a horizontal or vertical neighbor at least 24 luma levels away. Times are median native render milliseconds at four samples.

| Scene | 4 samples | Edges at 4 | 16 samples | Time at 4 |
|---|---:|---:|---:|---:|
| Beacon Steps | 277.0 → 74.9 | 742.5 → 528.7 | 32.8 → 26.0 | 23.6 → 24.8 |
| Lamp | 191.1 → 89.5 | 591.2 → 486.9 | 20.6 → 18.9 | 11.1 → 11.5 |
| Allegra | 322.1 → 307.1 | 1991.5 → 1954.3 | 53.9 → 53.1 | 89.7 → 90.1 |
| Porter | 293.2 → 61.4 | 547.6 → 415.1 | 26.7 → 22.2 | 10.6 → 11.5 |
| Carriage | 222.6 → 102.1 | 556.9 → 535.0 | 37.3 → 32.8 | 11.1 → 11.9 |

Carriage was reserved until after the final filter coefficients were chosen. Timing varies with host load. The reference still contains noise. The scores measure agreement with our own tracer. Fine cast shadows on a single surface can soften, and the filter leaves visible speckles on reflective materials at four samples. A blind preference comparison remains open.

Build from the studio root with dependencies installed. The [benchmark](guided.mjs) saves unmodified PNGs when given an output directory. It checks both error measures against the existing filter for each four-sample scene.

```sh
cargo build --release --locked --features gpu --manifest-path native-agent/Cargo.toml
node --import tsx benchmarks/denoise/guided.mjs /tmp/guided-4 4
node --import tsx benchmarks/denoise/guided.mjs /tmp/guided-16 16
```
