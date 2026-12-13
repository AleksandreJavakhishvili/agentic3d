# Native renderer benchmark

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
- Defaults are 96 × 72 pixels, 4 samples per pixel, 64 reference samples, one discarded warmup and three measured repetitions per pair. All numeric flags take positive integers. Reference samples must exceed measured samples. Limits are 16,777,216 pixels and 65,536 reference samples. Larger custom workloads can be slow, especially on CPU.

## Reading a result

Each repetition starts with a fresh evaluation. Times are milliseconds. The benchmark computes each median independently, averaging the middle two for even counts.

| Field          | Interval                                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `geometryMs`   | Wall time for `evaluate`, including validation, generation and transforms                                                                      |
| `buildMs`      | Native acceleration structure construction                                                                                                     |
| `traceMs`      | Native host's `renderMs`, including dispatch and completion                                                                                    |
| `traceImageMs` | Wall time from calling `traceImage` through frame packing, temporary I/O, process startup, native work, tone mapping, PNG encoding and cleanup |
| `endToEndMs`   | Wall time from starting evaluation through receiving the PNG in memory                                                                         |

Build and trace are inside `traceImageMs`. End-to-end uses a single elapsed interval per run. Fixture loading, report generation, reference rendering, PNG decoding and comparison are outside the timers. Warmup absorbs any initial executable build. Each call still starts a native process and pays any per-process pipeline setup.

After timing, the benchmark compares the final measured PNG with a fresh high-sample PNG from the same backend and scene. It averages squared differences over all 8-bit RGB channels, ignoring alpha. PSNR in dB is `10 log10(255² / mse)`, with the string `"Infinity"` for identical RGB. Higher values mean closer agreement. This measures convergence in display space. The finite reference shares deterministic sample sequences with the candidate and can share rendering defects. Scores cannot establish cross-backend accuracy.

## Local quick run

Apple M5 Max, Darwin 25.5.0 arm64, Node v24.22.1, 18 CPU threads reported. Default settings, medians in ms and PSNR in dB.

| Scene   | Backend | Geometry | Build | Trace | traceImage | End-to-end |  PSNR |
| ------- | ------- | -------: | ----: | ----: | ---------: | ---------: | ----: |
| Allegra | Metal   |     7.48 | 10.68 | 12.15 |     138.23 |     145.71 | 21.30 |
| Allegra | CPU     |     6.27 | 32.20 |  9.37 |     142.93 |     149.04 | 20.75 |
| Lamp    | Metal   |     0.83 |  5.97 |  8.75 |      37.63 |      38.47 | 24.27 |
| Lamp    | CPU     |     0.56 |  0.49 |  1.31 |       7.51 |       8.07 | 23.49 |

These thumbnails emphasize fixed costs. Use larger images and more repetitions before drawing conclusions about throughput. The local figures are observations from a shared worktree, unsuitable as pass/fail thresholds.
