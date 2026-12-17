# Reflection detail at 32 samples

The [songbird reviewers](../songbird/README.md) identified uneven brass reflections and grainy enamel. This experiment isolates a narrower question. Can we reduce highlight and edge error without changing the scene or tracing more rays?

Across both seeds and backends the full-frame error fell in all 16 comparisons. The table shows the range of percentage reductions per scene.

| Scene | Whole frame | Edges | Bright pixels |
|---|---:|---:|---:|
| Bird 1 | 2.20–2.35 | 3.72–3.94 | 7.02–8.58 |
| Bird 2 | 1.68–1.86 | 3.42–3.75 | 4.88–6.30 |
| Speaker | 1.79–2.05 | 3.74–4.04 | 2.57–2.97 |
| Pendant | 2.57–2.76 | 2.26–2.48 | 6.57–7.17 |

Teal error on bird 2 increased by 0.04% on CPU and 0.09% on Metal at seed 0. Enamel grain remains open.

Use commit 2c4c099 for these historical scores. Later builds include [matte changes](../matte/README.md). Run from the repository root with npm dependencies installed. Omit the Metal run on other platforms. Start with a fresh .local/gloss directory since reference renders are cached.

```sh
(cd native-agent && cargo build --release --locked --features web-export,metal)
node benchmarks/gloss/render.mjs reference
node benchmarks/gloss/render.mjs smooth studio
BACKEND=metal node benchmarks/gloss/render.mjs smooth studio
node benchmarks/gloss/score.mjs > .local/gloss/results.json
```

The revised birds use 512 px square frames. Stereo and openwork use 320 px. The reference is a separate unfiltered CPU render at 512 samples with split sampling and seed 7431. Both candidates use paired sampling and seeds 0 and 89. Each comparison holds scene, camera, exposure, backend and sample count constant. The reference is noisy and shares our renderer's biases.

[Raw scores](results.json) give RGB RMSE in 8-bit PNG values. The console reports percentage reductions relative to smooth for the whole frame, edges, bright pixels, teal and gold. An edge differs from its left or upper neighbor by more than 32 in any reference channel. Bright pixels reach 235 in any channel. Color masks approximate regions and can include unrelated materials. All masks derive solely from the reference.

The initial wider filter blurred detail and raised overall error on three CPU scenes. The selected approach keeps the first pass where a second pass could blur mixed coverage, textures or sharp reflections. The same scenes guided development, so these are tuning results. They do not establish a blind preference, a speedup or a win against Cycles.
