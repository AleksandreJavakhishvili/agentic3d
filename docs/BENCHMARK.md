# Native renderer benchmark

See the [shared-mesh comparison](../benchmarks/cost/README.md#render-throughput) for CPU acceleration checks and Cycles measurements.

Run from `studio/` with the project's Node environment and native toolchains. The CPU host needs a C++20 compiler. Metal needs a compatible Mac, Swift compiler and ray tracing support. The tracer reuses its normal `.local/bin` build cache. The benchmark reads no project database and saves no gallery shots.

```sh
npm run -s bench > /tmp/studio-quick.json
npm run -s bench -- --backend cpu --fixture lamp
npm run -s bench -- --backend metal --width 320 --height 240 --samples 16 --reference 256 --warmup 2 --repeats 7
```

Progress goes to stderr. Stdout contains one JSON report with host, settings, fixture hashes, backend device, CPU thread count where available, individual timings, medians and image error. Keep it with the source revision and any local changes. Use the same settings, fixture hashes, machine and power mode for comparisons. Run on an idle host and repeat the whole command to check variability.

## Workload

- `--fixture allegra|lamp|both` defaults to both, in order. Allegra uses `examples/allegra.json` and Orbital lamp uses `examples/assembly.json`. Each SHA-256 covers the parsed fixture serialized with `JSON.stringify`. Generator defaults also depend on the checkout.
- `--backend metal|cpu|both` defaults to both on macOS arm64 and CPU elsewhere. Runs are sequential, Metal first when both are selected. A requested backend failure stops the run. Use `--backend cpu` on machines without usable Metal.
- Defaults are 96 × 72 pixels, 4 samples per pixel, 64 reference samples, one discarded warmup and three measured repetitions per pair. All numeric flags take positive integers. Reference samples must exceed measured samples. Limits are 16,777,216 pixels and 1,024 reference samples. Larger custom workloads can be slow, especially on CPU.

## Reading a result

Each repetition starts with a fresh evaluation. Times are milliseconds. The benchmark computes each median independently, averaging the middle two for even counts.

| Field          | Interval                                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `geometryMs`   | Wall time for `evaluate`, including validation, generation and transforms                                                                      |
| `buildMs`      | Native acceleration structure construction                                                                                                     |
| `traceMs`      | Native host's `renderMs`, including dispatch and completion                                                                                    |
| `traceImageMs` | Wall time from calling `traceImage` through frame packing, temporary I/O, process startup, native work, tone mapping, PNG encoding and cleanup |
| `endToEndMs`   | Wall time from starting evaluation through receiving the PNG in memory                                                                         |

Build and trace are inside `traceImageMs`. End-to-end uses a single elapsed interval per run. Fixture loading, report generation, reference rendering, PNG decoding and comparison are outside the timers. The reference render absorbs any initial executable build. Each call still starts a native process and pays any per-process pipeline setup.

Each timed render is compared with a high-sample PNG from the same backend and scene. It averages squared differences over all 8-bit RGB channels, ignoring alpha. PSNR in dB is `10 log10(255² / mse)`, with the string `"Infinity"` for identical RGB. Higher values mean closer agreement. This measures convergence in display space. The reference uses the random sampler at seed 65535. Timed trials use seeds starting at zero. Aggregate PSNR uses the mean of the per-run RGB errors. The finite reference still contains noise and can share rendering defects. Scores cannot establish cross-backend accuracy.

## Progressive sampling

The optional `--sampler random|progressive|both` defaults to random. With both samplers the harness alternates execution order on successive repetitions and uses the same trial seed for the pair. Run up to 65,535 measured repetitions. The 16-bit seed identifies the sequence within a backend. Results from different backends can differ.

```sh
npm run -s bench -- --sampler both --backend both --width 192 --height 144 --samples 32 --reference 512 --warmup 1 --repeats 5
c++ -O3 -std=c++20 tests/sampling.cpp -o /tmp/verify-sampler
/tmp/verify-sampler
```

The [paired run](results/sampling.json) on Apple M5 Max used standard tone mapping, no denoising and full sample counts. Each timing is median native tracing time in ms. Each error is mean RGB squared error against the independently seeded reference.

| Scene | Backend | Random error | Progressive error | Reduction | Random ms | Progressive ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Allegra | Metal | 64.80 | 57.70 | 11% | 19.89 | 19.00 |
| Allegra | CPU | 64.96 | 54.38 | 16% | 202.20 | 198.45 |
| Lamp | Metal | 95.85 | 69.46 | 28% | 15.09 | 16.22 |
| Lamp | CPU | 49.48 | 22.76 | 54% | 29.47 | 31.63 |

Progressive sampling had lower error on all 20 measured pairs. The lamp took slightly longer to trace. These are measurements for two specific scenes and devices may behave differently.

The [shared native sampler](../native/sampling.h) produces eight scrambled 2D Sobol pairs per ray path, then uses the existing pseudorandom generator. The first pair jitters the camera. Later dimensions follow path decisions, including light and material samples. At a power-of-two sample count N, each pair covers every cell once in any regular grid with power-of-two sides and N cells. This property holds before path-dependent branching. The standalone test checks 128 pixel keys and every pair and grid shape up to N = 1,024. Adaptive stopping still uses the existing heuristic. Its variance measure cannot be interpreted as an independent-sample confidence interval.

## Local quick run

Historical run before independent reference seeds. Apple M5 Max, Darwin 25.5.0 arm64, Node v24.22.1, 18 CPU threads reported. Default settings, medians in ms and PSNR in dB.

| Scene   | Backend | Geometry | Build | Trace | traceImage | End-to-end |  PSNR |
| ------- | ------- | -------: | ----: | ----: | ---------: | ---------: | ----: |
| Allegra | Metal   |     7.48 | 10.68 | 12.15 |     138.23 |     145.71 | 21.30 |
| Allegra | CPU     |     6.27 | 32.20 |  9.37 |     142.93 |     149.04 | 20.75 |
| Lamp    | Metal   |     0.83 |  5.97 |  8.75 |      37.63 |      38.47 | 24.27 |
| Lamp    | CPU     |     0.56 |  0.49 |  1.31 |       7.51 |       8.07 | 23.49 |

These thumbnails emphasize fixed costs. Use larger images and more repetitions before drawing conclusions about throughput. The local figures are observations from a shared worktree, unsuitable as pass/fail thresholds.

## Frame preparation and repeated rendering

Run `npm run -s bench:pipeline -- metal` or `npm run -s bench:pipeline -- cpu` with ffmpeg available. The harness creates a temporary workspace. For a baseline, run the same tool from a checkout of `84c7a72` with the tool copied into `tools/`. Recorded medians in milliseconds on Apple M5 Max, Node 24.22.1 follow. Each timing excludes one warmup.

| Workload | Metal before | Metal after | CPU before | CPU after |
| --- | ---: | ---: | ---: | ---: |
| Lamp still | 82.8 | 76.7 | 75.9 | 61.1 |
| Allegra still | 177.9 | 97.6 | 272.5 | 192.7 |
| Moon Orchard still | 219.5 | 100.6 | 270.6 | 161.5 |
| Moon Orchard six-frame movie | 1336.1 | 513.9 | 1649.2 | 885.4 |

Stills use five timed runs on an evaluated scene, 640 × 400 at two samples per pixel with filmic mapping. Each includes scene packing, native rendering, display processing, metrics and gallery writes. Separately timed packing measured 75.8 → 7.7 ms on Allegra and 113.5 → 7.7 ms on Moon Orchard during the Metal run. Each referenced vertex now transforms once per instance. The packet format and sizes remain unchanged. The movie uses three timed runs of the first 1.5 seconds of the winning recording at 4 fps including simulation and H.264 encoding. Raw RGBA frames stream to ffmpeg.

The **lighting trial uses automatic backend selection in both runs**. Eight 320 × 240 denoised Allegra candidates at four samples per pixel took 1372.9 → 315.8 ms in the first comparison and 1390.1 → 326.5 ms in the second. Each median covers three searches including evaluation, metering and gallery writes. Reusing linear radiance avoids retracing exposure edits. The CPU column above applies only to stills and movies.

All scene packet hashes, still RGBA hashes, decoded movie RGBA hashes and eight lighting PNG hashes matched their respective baselines. Hashing and decoding run outside the timers. These are local low-sample measurements. Higher path counts, other machines and software versions can change the results. See [Metal baseline](results/pipeline-metal-before.json), [Metal updated](results/pipeline-metal-after.json), [CPU baseline](results/pipeline-cpu-before.json) and [CPU updated](results/pipeline-cpu-after.json).

## Frame preparation and lighting search

Run `node --import tsx tools/frame-benchmark.ts` in the studio directory. It creates and removes an isolated workspace and reports three trials of each workload. For a comparison with older code, copy the same tool into a checkout of `a728deb`. Use the same Node environment, fixture and prebuilt native renderer in both checkouts.

The [jade tea set](../examples/subdivision.json) has six subdivision surfaces with 136,448 triangles. The motion workload samples 12 lid rotations and exposures over one second, including the initial scene evaluation. It measures preparing frames in memory and excludes pixel tracing and encoding. The other workload is a complete SDK lighting search with six candidates at 96 × 96, two samples per pixel, and three distinct native traces. The search includes workspace reads, geometry, light selection, rendering and gallery writes.

| Workload | Previous ms | Prepared geometry ms | Median ratio |
|---|---|---|---|
| 12 frame samples | 2148, 2150, 2157 | 183, 192, 178 | 11.7× |
| Lighting search | 1571, 1248, 1237 | 389, 377, 364 | 3.3× |

Measured on Apple M5 Max, Metal, Node 24.22.1. The old checkout ran first. System load, caches and other test processes can affect these timings. Each trial returned the same sampled matrix and exposure sum (66.51497721079309) and lighting score (99.96943554297388). Separate tests compare sampled poses with full evaluation and verify byte-identical CPU PNGs for independently evaluated candidate scenes. These timings apply to this geometry-heavy workload. At larger image sizes tracing can dominate.

## Metal reflection study

Run `node --import tsx tools/reflection-study.ts` on a ray-tracing Mac. It prints JSON and saves two offline CPU versus Metal comparison pages under the workspace exports directory. The [baseline](results/reflections-before.json) used the native renderer from commit `a839e1a` with the same harness and fixtures as the [updated run](results/reflections-after.json).

The 384 × 160 brass study varies roughness under three panels with the environment off. The 224 × 224 Allegra study uses the default ring scene including its environment and glass. Each path uses progressive sampling, standard display mapping and no denoising. Within each renderer, compare 16 samples at seeds 0–4 against its own 256-sample image at seed 65535. The first two rows for each scene show mean RGB squared error across those five runs. The last row compares the two 256-sample reference images directly.

| Scene | Comparison | Before | After |
| --- | --- | ---: | ---: |
| Brass | Metal against own reference | 629.11 | 68.70 |
| Brass | CPU against own reference | 80.57 | 68.63 |
| Brass | CPU against Metal | 1008.30 | 2.43 |
| Allegra | Metal against own reference | 142.95 | 142.31 |
| Allegra | CPU against own reference | 142.24 | 160.09 |
| Allegra | CPU against Metal | 149.47 | 30.13 |

The two backends agree more closely on both fixtures. The CPU ring has 12.6% more error at this low sample budget. The environment, emitter visibility and reflection model changed together, so this experiment cannot attribute that regression to a single change. Lower disagreement alone does not prove physical accuracy. A [separate test](../tests/reflection.test.ts) integrates radiance numerically over an off-axis panel and checks both native paths at four roughness values. It also checks back-facing panels, direct camera visibility and mirror reflection.

### Multi-bounce noise

The [baseline](results/roulette-before.json) at `773de95` and the [follow-up](results/roulette-after.json) used the reflection study above on the same Apple M5 Max. Run `node --import tsx tools/reflection-study.ts` with the current harness on each renderer. Each row reports mean display MSE across five seeds at 16 samples against that version's own 256-sample reference, and median native render time for the five trials. Timings exclude scene preparation and PNG encoding.

| Scene | Backend | Previous MSE | Current MSE | Previous ms | Current ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Allegra | CPU | 160.09 | 112.77 | 207.84 | 250.41 |
| Allegra | Metal | 142.31 | 91.80 | 15.95 | 17.59 |
| Brass | CPU | 68.63 | 68.46 | 122.11 | 125.51 |
| Brass | Metal | 68.70 | 68.48 | 11.37 | 10.89 |

Previously even a perfectly transparent boundary risked terminating a bright path after the fifth bounce. Random termination needs extra weight on surviving paths to preserve the mean, which can produce noisy highlights. Both renderers now keep paths whose strongest RGB weight is at least 1/8 until they exit or reach the existing depth limit. Dimmer paths survive with probability `max(0.05, 8 × peak weight)` and receive inverse probability weighting. The threshold trades time for lower variance. A one-sample regression test sends light through eight index-matched interfaces and checks every pixel against the expected display value.

The ring's error fell 29.6% on CPU and 35.5% on Metal. Median native time rose 20.5% and 10.3% respectively. Brass showed little change. The ring's CPU versus Metal reference MSE also fell from 30.13 to 23.64. These measurements cover two scenes at fixed sample counts. Equal-time quality and performance on other hardware remain unmeasured.

## Check a renderer change

Capture a control before editing and a candidate afterwards. Keep the control file unchanged. In Bash or zsh, use the same argument array for both runs.

```sh
args=(--backend cpu --sampler progressive --denoise --width 224 --height 224 --samples 16 --reference 256 --repeats 5)
npm run -s bench -- "${args[@]}" > /tmp/control.json
# Apply the proposed change here.
npm run -s bench -- "${args[@]}" --baseline /tmp/control.json > /tmp/candidate.json
```

Use `--scene examples/carriage.json` in both commands to test another portable scene instead of the built-in pair. Keep at least one scene outside tuning. With `--denoise`, only timed images are filtered. The reference stays unfiltered. Inspect the resulting images separately for artistic quality.

The comparison requires identical host metadata, settings, cases, device, thread count, fixture hash and high-sample reference PNG hash. A changed reference prevents automatic comparison. Review it separately before capturing a new baseline. Exit 1 indicates an error or incompatible inputs. Exit 2 writes a report with a regression if any individual case increases mean squared error by more than 2% or median end-to-end time by more than 15%. Exit 0 means within these initial tolerances. The thresholds are engineering choices. Retest noisy timing failures on a quiet machine. Retain raw reports and rejected experiments alongside conclusions.

The [render workflow](../.github/workflows/render.yml) runs the two built-in scenes sequentially on one Linux runner for pull requests or a manual baseline ref. It archives reports even on failure. If the base predates comparison support, it warns and records only the candidate. Local checkouts and dashboards do not automatically publish results or change engine code. See the [first denoising experiment](../benchmarks/denoise/README.md).
