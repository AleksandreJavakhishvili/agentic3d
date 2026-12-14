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
