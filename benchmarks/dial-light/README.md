# Studio previews at 16 samples

Two blind agent reviewers compared clocks 3 and 4 in opposite orders without build labels. Both preferred the revised render in both pairs. Both noted slightly softer reflections on the red metal case and readable fine detail. Grain remains around the feet and bezel. These fixed scenes come from the [clock creation study](../dial/README.md).

| Clock | Earlier studio | Revised studio |
|---|---|---|
| 3 · metal | ![Original metal](../dial/run-3/revised.png) | ![Revised metal](clock3.png) |
| 4 · matte | ![Original matte](../dial/run-4/revised.png) | ![Revised matte](clock4.png) |
| 1 | ![Original 1](../dial/run-1/revised.png) | ![Revised 1](clock1.png) |
| 2 | ![Original 2](../dial/run-2/revised.png) | ![Revised 2](clock2.png) |

## Image quality

[Measurements](results.json) cover twelve scenes, CPU and Metal, and seeds 0 and 89. Each 16-sample paired render is compared with a separate 512-sample CPU split-sampler reference without filtering. That reference still contains noise. The images above use CPU seed 0. The [score script](../gloss/score.mjs) uses RGB root mean square error in 8-bit PNG space. Positive percentages below indicate lower error. The separate betweenSeeds entries measure repeatability.

| Clock region | Change in error across builds, seeds and clocks |
|---|---:|
| Full frame | 7.05–11.15% lower |
| Top 35 rows | 33.27–35.97% lower |
| Feet and nearby floor | 7.05–13.33% lower |
| Red housing mask, metal clock 3 | 9.85–10.92% lower |
| Central dial edges | 0.04% higher to 0.14% lower |

The housing mask selects red pixels and can include the cap. The foot rectangle also includes part of the case. The dial metric samples strong reference edges in a central rectangle. It cannot establish exact edge preservation. Full-frame error fell in all 48 comparisons. A development version filtered every reflective finish and increased pendant error by 0.30–0.36%. Restricting the extra reflective pass to metals with roughness at least 0.25 held the pendant change below 0.01%. Glass and polished metals keep their earlier filtering.

## Time and replay

Eight alternating paired CLI runs after one warm-up per build on clock 3 gave median [CPU](cpu.json) times of 576.0 and 575.1 ms and [Metal](metal.json) times of 87.3 and 89.1 ms. These include loading and PNG writing. The small differences do not establish a speed advantage.

Build the earlier 5c7254d and revised native CLIs with web-export and metal, LTO disabled and 16 codegen units. Run from the repository root with the revised build at the default release path. Use a fresh .local/dial-light directory to regenerate all references.

```sh
export COMPARE_DIAL=1
export AGENTIC3D_BASELINE=/absolute/path/to/5c7254d/agentic3d
node benchmarks/gloss/render.mjs reference
for backend in cpu metal; do
  BACKEND=$backend AGENTIC3D_CANDIDATE=$AGENTIC3D_BASELINE node benchmarks/gloss/render.mjs previous
  BACKEND=$backend node benchmarks/gloss/render.mjs studio
  BACKEND=$backend node benchmarks/backdrop/time.mjs
done
node benchmarks/gloss/score.mjs > .local/dial-light/results.json
```
