# Sampling fine edges

In the native CLI, use `{"samples":32,"adaptive":"edges","sampler":"paired","denoise":"studio"}` for a preview that spends more samples on mixed surfaces. The first 16 primary rays determine which pixels receive another 16. The filter uses the interior sample budget. Existing fixed and variance-adaptive requests retain their settings.

| Scene | Fixed 16 | Edges, cap 32 |
|---|---|---|
| Clock | ![Fixed clock](../dial-light/clock3.png) | ![Adaptive clock](clock3-cpu-edges-0.png) |
| Pendant | ![Fixed pendant](pendant-cpu-studio-0.png) | ![Adaptive pendant](pendant-cpu-edges-0.png) |

Two blind agent reviewers saw the CPU seed 0 pairs in opposite orders. One tied the clocks and narrowly preferred the fixed pendant. The other narrowly preferred the adaptive clock and tied the pendants. The differences are subtle at this scale.

## Accuracy and cost

The [48 comparisons](results.json) use the same [12 scenes and masks](../dial-light/README.md) on CPU and Metal with seeds 0 and 89. Each render is scored against a separate undenoised 512-sample CPU reference. The reference still contains noise. Error is RGB root mean square error in 8-bit PNG space. The edge mask selects pixels with a reference channel jump above 32 against their left or upper neighbor. This includes fine material contrasts.

| Compared with | Lower edge error | Lower full-frame error |
|---|---:|---:|
| Fixed 16 | 48/48 | 48/48 |
| Fixed 17 | 40/48 | 40/48 |
| Fixed 32 | 8/48 | 0/48 |

Against fixed 16, edge error fell 2.71–16.30% and whole-frame error fell 0.89–14.02%. Clock dial edge error fell 8.45–14.98%. Some small masks regressed, including a 0.57% increase on gold pixels. The mode averaged 16.27–18.32 primary samples per pixel across individual frames. In 36 frames the average was below 17. Fixed 17 is an approximate cost control. The studio filter changes above 16 samples, so comparisons with fixed 17 and 32 include a different reconstruction pass.

| Median CLI time on 384 px clock 3 | Fixed 16 | Edges | Fixed 32 |
|---|---:|---:|---:|
| [CPU](cpu.json) | 563.9 ms | 578.1 ms | 990.7 ms |
| [Metal](metal.json) | 85.5 ms | 89.8 ms | 96.4 ms |

Six trials after a warm-up cycle used all six execution orders and paired seeds within each trial. Times include reading the project and writing the PNG. Fixed 32 was best for full-frame accuracy on every scene. The sample count does not capture secondary rays or GPU scheduling overhead.

## Reproduction

Use the native release build with web-export and metal, LTO off and 16 codegen units. The render script reuses existing reference files in .local/dial-light. Start with a fresh directory to regenerate them.

```sh
export COMPARE_DIAL=1
out=$(mktemp -d)
node benchmarks/gloss/render.mjs reference
for backend in cpu metal; do
  BACKEND=$backend node benchmarks/gloss/render.mjs studio edges fixed17 full > "$out/edges-$backend"
  BACKEND=$backend node benchmarks/edges/time.mjs > "$out/$backend.json"
done
for mode in edges fixed17 full; do
  SCORE_MODE=$mode node benchmarks/gloss/score.mjs > "$out/$mode.json"
done
node benchmarks/edges/report.mjs "$out" > "$out/results.json"
```
