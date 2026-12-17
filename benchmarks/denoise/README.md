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

The original implementation at [af04bce](https://github.com/AleksandreJavakhishvili/agentic3d/commit/af04bce) produced the results in this section. See [glass and metal previews](#glass-and-metal-previews) for the revised filter.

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

## Glass and metal previews

The native CPU host now uses variation between paths to guide filtering on reflective and transparent surfaces. The tracer shares its running variance estimate with adaptive sampling. The Rust filter uses the estimated RGB variance of the mean as a noise indicator. It limits mixing across material, depth and normal discontinuities. A bright, steady pixel gets protection against noisy darker neighbors. The extra guide value brings storage to 24 bytes per pixel, about 47.5 MiB at 1920×1080. The change applies only to `"denoise":"guided"`.

| Original guided | Revised guided | 384-sample reference |
|---|---|---|
| ![Original Allegra at four samples](allegra-old-4-1.png) | ![Revised Allegra at four samples](allegra-new-4-1.png) | ![Allegra reference](allegra-reference.png) |
| ![Original blue stones at sixteen samples](dispersion-old-16-1.png) | ![Revised blue stones at sixteen samples](dispersion-new-16-1.png) | ![Blue stone reference](dispersion-reference.png) |

The [paired report](specular.json) uses three progressive seeds at each sample count, alternating the run order. Original means the guided filter in af04bce. Each comparison uses one independent unfiltered random reference from that build. The two wedges use a glass and copper material combination reserved until the last filter version. Table entries are 8-bit display RGB MSE, original → revised. Edge scores use the same mask as above.

| Scene | 4 samples | Edges at 4 | 16 samples | Edges at 16 |
|---|---:|---:|---:|---:|
| Allegra | 307.1 → 162.4 | 1954.3 → 1103.2 | 53.1 → 50.8 | 362.4 → 349.8 |
| Lamp | 89.5 → 44.5 | 486.9 → 421.7 | 18.9 → 15.8 | 145.5 → 134.2 |
| Glass spindle | 131.5 → 91.5 | 820.6 → 491.8 | 30.3 → 27.4 | 186.2 → 158.9 |
| Blue stones with dispersion | 1726.5 → 522.6 | 5812.4 → 1996.2 | 383.7 → 245.4 | 1390.1 → 953.8 |
| Clear carriage | 98.1 → 83.3 | 417.2 → 333.7 | 30.5 → 29.3 | 117.0 → 106.3 |
| Glass and copper wedges | 172.0 → 70.9 | 1077.7 → 533.6 | 39.2 → 25.7 | 302.7 → 205.9 |

**Highlight regression.** On the brightest 1% of Allegra reference pixels including ties, error at 16 samples rose from 18.12 to 18.63. At four samples it fell from 161.9 to 88.1. The mask measures bright image regions, which can include the background. The first candidate raised the 16-sample result to 21.83. Narrowing the tolerance on all high-count pixels reduced it to 17.3 but increased whole-image error from 53.1 to 56.1. The selected version narrows the tolerance more on bright surfaces. Fine facets can still soften. Progressive paths and spectral channel cycling are correlated, so the variance estimate is a filtering heuristic. These comparisons establish image agreement with our own reference, and provide no blind preference or speed ranking.

Reproduce from the repository root with the studio dependencies installed. Run the builds in separate checkouts to preserve the baseline. The script exits with an error on higher full-frame or edge MSE and reports highlight regressions separately.

```sh
trial="$(mktemp -d)"
git worktree add --detach "$trial/control" af04bce
cargo build --locked --release --features gpu --manifest-path "$trial/control/native-agent/Cargo.toml"
cargo build --locked --release --features gpu --manifest-path native-agent/Cargo.toml
node --import tsx benchmarks/denoise/specular.mjs "$trial/control/native-agent/target/release/agentic3d" "$trial/images" > "$trial/report.json"
git worktree remove "$trial/control"
```

## Diffuse outliers

The native CPU option `"denoise":"robust"` adds a variance check before guided filtering. With a release CLI, run `node --import tsx benchmarks/denoise/robust.mjs /tmp/robust-images` to reproduce the [paired trials](robust.json). All scenes use 256 × 192 filmic rendering. Allegra uses a fixed exposure of −0.375 EV. Each pair shares one progressive seed and 24 samples. The unfiltered reference uses 384 random samples with a separate seed.

| Guided | Robust | Reference |
|---|---|---|
| ![Guided ring](diffuse-guided-1.png) | ![Robust ring](diffuse-robust-1.png) | ![Reference ring](diffuse-reference.png) |

Values are guided / robust over three seeds. RGB mean squared errors use 8-bit display values. The edge mask uses a reference luminance difference of at least 24 between adjacent pixels. The highlight mask uses the brightest 1% of reference pixels including ties.

| Scene | RGB error | Edge error | Highlight error | Median ms |
|---|---:|---:|---:|---:|
| Allegra | 53.58 / 51.34 | 247.31 / 245.56 | 68.33 / 68.33 | 608 / 632 |
| Lamp | 10.86 / 10.88 | 83.30 / 83.42 | 3.70 / 3.70 | 88 / 92 |
| Stereo | 18.82 / 18.80 | 81.51 / 81.52 | 27.19 / 27.19 | 257 / 251 |
| Carriage | 20.48 / 20.33 | 96.17 / 96.17 | 36.06 / 36.06 | 90 / 98 |
| Openwork | 32.54 / 32.52 | 168.63 / 168.62 | 26.27 / 26.27 | 330 / 353 |

On Allegra, the average number of pixels at least 48 luminance levels too bright fell from 92.3 to 76 across the whole image. The count at least 48 levels too dark stayed at 48.7. These counts include the ring itself. The floor looks cleaner, but the reference still has sampling noise. The extra step can suppress genuine, concentrated caustics on diffuse surfaces. Keep guided filtering for general use.

## Low-sample previews

The [fresh CLI delivery trial](../catalog/README.md#import-a-lamp-from-disk) exposed noise on the blue desk lamp. The CPU tracer now preserves material guides for unpigmented finish grain smaller than one pixel at up to 16 samples. Rust uses the variance of the sample mean to filter noisy diffuse surfaces once more at a four-pixel stride for 2–16 samples. This pass checks adjacent material IDs, depth and normal continuity. It reuses the existing scratch buffer. The change applies to guided and robust filtering. This study measures guided previews.

| Random 4, unfiltered | Previous guided 4 | Revised guided 4 |
|---|---|---|
| ![Unfiltered desk lamp](desk-raw-4-1.png) | ![Previous guided desk lamp](desk-old-4-1.png) | ![Revised guided desk lamp](desk-new-4-1.png) |

| Revised guided 16 | Unfiltered 384 |
|---|---|
| ![Higher quality preview](desk-new-16-1.png) | ![Desk lamp reference](desk-reference.png) |

[Paired results](preview.json) use the Rust CPU host at 256 × 192 with standard tone mapping. Each pair shows previous / revised guided filtering with progressive sampling. RGB error is mean squared error in 8-bit display values across seeds 1–3 against the same independent 384-sample random reference. Lower is better. Times are median render milliseconds. The wedges were reserved until the filter was fixed. This scene also appears in earlier studies.

| Scene | RGB error at 4 | RGB error at 16 | Edge error at 4 | Time at 4 (ms) |
|---|---:|---:|---:|---:|
| Desk lamp | 168.20 / 135.19 | 45.46 / 41.01 | 859.46 / 743.59 | 124 / 128 |
| Allegra | 162.43 / 162.17 | 50.80 / 50.74 | 1103.19 / 1103.27 | 229 / 213 |
| Beacon Steps | 74.93 / 66.74 | 26.01 / 23.69 | 528.71 / 528.43 | 37 / 42 |
| Carriage | 86.63 / 82.48 | 31.61 / 30.43 | 446.55 / 446.34 | 17 / 19 |
| Assembly | 44.51 / 40.78 | 15.82 / 14.92 | 421.67 / 421.65 | 23 / 23 |
| Wedges | 70.86 / 68.74 | 25.66 / 25.15 | 533.56 / 533.56 | 12 / 15 |

The lamp’s four-sample error fell 19.6% versus previous guided filtering. Switching the unfiltered random baseline to the revised guided progressive settings reduced error from 1,081.29 to 135.19. Most of that larger difference comes from settings already available before this change. Speckles remain inside the shade. Allegra edge error increased by 0.083 at four samples and 0.019 at sixteen. Assembly highlight error increased from 4.113 to 4.130 at sixteen. The extra pass can soften shadows and adds work, particularly on cheap scenes. The report measures convergence to a noisy reference from this engine. It cannot establish visual preference or accuracy against photographs.

Run from the studio root with an earlier release binary from bde9b8b. Build both with the same flags. The script checks pixel equality for unfiltered four-sample renders on all three seeds and guided 32-sample renders on seed 1.

```sh
cargo build --locked --release --features gpu --manifest-path native-agent/Cargo.toml
node --import tsx benchmarks/denoise/specular.mjs --preview "$OLD_BINARY" /tmp/preview-images > /tmp/preview.json
```

## Split glass sampling

The native Rust host now exposes `sampler:"split"` on the CPU. It uses the existing C++ tracer. At the first visible air-to-glass interface, the tracer follows both reflection and transmission with their Fresnel weights when both directions are valid. Later interactions continue with one sampled path. The camera sample count stays fixed while the work per sample can grow. The ordinary progressive sampler remains available.

| Progressive, 16 | Split, 16 | Unfiltered reference, 384 |
|---|---|---|
| ![Clear stones progressive](split-allegra-old-16-1.png) | ![Clear stones split](split-allegra-new-16-1.png) | ![Clear stones reference](split-allegra-reference.png) |
| ![Blue stones progressive](split-dispersion-old-16-1.png) | ![Blue stones split](split-dispersion-new-16-1.png) | ![Blue stones reference](split-dispersion-reference.png) |

The [paired report](split.json) compares progressive on a6be817 with split on the revised build, using identical 256 × 192 guided settings and seeds 1–3. Seed 1 progressive pixels also matched between binaries at both counts. The reference uses 384 random samples with seed 65535. RGB error is mean squared error in display values. Times are median render milliseconds, excluding process startup. Each pair shows progressive / split.

| Scene | RGB error at 4 | RGB error at 16 | Edge error at 16 | Time at 16 (ms) |
|---|---:|---:|---:|---:|
| Allegra | 162.17 / 119.83 | 50.74 / 40.12 | 349.85 / 274.56 | 493 / 566 |
| Blue stones | 532.65 / 369.17 | 232.92 / 175.62 | 909.50 / 685.56 | 491 / 597 |
| Glass spindle | 86.69 / 74.26 | 26.16 / 23.13 | 158.96 / 116.11 | 43 / 47 |
| Clear carriage | 75.71 / 71.11 | 27.39 / 26.35 | 106.23 / 99.95 | 66 / 87 |
| Wedges | 68.74 / 51.96 | 25.15 / 22.27 | 205.86 / 176.57 | 32 / 37 |
| Opaque assembly | 40.78 / 40.78 | 14.92 / 14.92 | 134.21 / 134.21 | 61 / 53 |

We rejected a stronger smoothing pass. On the four-sample Allegra it reduced RGB error to 146.31 but reduced edge contrast from 0.684 to 0.576. It also increased 16-sample error. Instead, the split sampler achieved 0.678 at four samples and 0.721 at sixteen. Clear carriage highlight error increased slightly from 24.314 to 24.340 at sixteen. These are known scenes from previous experiments, including wedges.

The [contrast test](contrast.mjs) takes each horizontal and vertical pair whose reference luminances differ by at least 24. It fits a slope through the origin from reference differences to observed differences. Matching contrast gives a slope of one. It also counts gradient sign reversals and mean absolute gradient error. For blue stones at sixteen samples, slope increased from 0.614 to 0.644 and reversals fell from 16.6% to 12.8%. Facets are still softer than the reference. These measurements use a noisy reference from our own renderer and cannot establish visual preference or physical accuracy.

### Rendering time and quality

A [second experiment](split-time.json) used the same new binary for both modes, alternating order over seeds 4–9. The progressive sampler got 24 samples and split got 21. Both counts give equal coverage across the three wavelength groups. The clear ring improved from 37.28 to 33.42 RGB error with median time rising from 627 to 648 ms. Its contrast slope fell from 0.728 to 0.721. Blue stones improved from 178.83 to 150.71 with median time rising from 641 to 777 ms. These were different time budgets.

In a [follow-up with 30 progressive samples](split-time30.json) on the same seeds, the clear ring favored progressive for accuracy (32.06 versus 33.42) and split for time (726 versus 643 ms). For blue stones the 21-sample split mode had both lower error (150.71 versus 160.77) and shorter median time (777 versus 836 ms). The two modes had similar gradient slopes on the blue stones (0.672 and 0.673). This small trial suggests trying split on dispersive glass. It does not establish an equal-time win across scenes.

### Reproduce the glass tests

From studio, build the old release at a6be817 in a separate worktree using the same flags as the current release. Set OLD_BINARY to the resulting agentic3d executable. The analytical test sends a ray through a glass interface between red and green light panels and checks reflected and transmitted energy for three refractive indices. It also checks wavelength weights, refraction direction and total internal reflection.

```sh
cargo build --locked --release --features gpu --manifest-path native-agent/Cargo.toml
TEST_RENDER=1 node --import tsx --test tests/bvh.test.ts benchmarks/denoise/contrast.test.mjs
node --import tsx benchmarks/denoise/specular.mjs --split "$OLD_BINARY" /tmp/glass > /tmp/split.json
node --import tsx benchmarks/denoise/split-time.mjs > /tmp/split-time.json
node --import tsx benchmarks/denoise/split-time.mjs 30 > /tmp/split-time30.json
```

## Metal glass comparison

Apple M5 Max, Rust release host, 256 × 192, guided filter, three seeds per cell. Times are median render milliseconds. Errors are mean RGB MSE against each backend's own unfiltered 384-sample random reference. Lower is better. Each mode overrides the shared backend default. The harness rotates trial order and records [individual measurements](metal-glass.json).

| Scene | Samples | CPU split ms / MSE | Metal progressive ms / MSE | Metal split ms / MSE | Metal split MSE against CPU reference |
|---|---:|---:|---:|---:|---:|
| Allegra | 12 | 464 / 50.8 | 81 / 48.6 | 81 / 38.8 | 46.7 |
| Allegra | 48 | 1466 / 21.8 | 95 / 19.2 | 116 / 17.1 | 28.9 |
| Blue stones | 12 | 470 / 201.9 | 67 / 261.4 | 83 / 198.5 | 206.3 |
| Blue stones | 48 | 1592 / 103.1 | 82 / 122.4 | 110 / 102.1 | 108.2 |

| CPU split | Metal progressive | Metal split | Metal reference |
|---|---|---|---|
| ![CPU](gpu-cpu-12-1.png) | ![Progressive](gpu-progressive-12-1.png) | ![Split](gpu-metal-12-1.png) | ![Reference](gpu-metal-reference.png) |

The first three images use 12 samples and seed 1. Fine facets remain soft. Metal split reduced error at equal sample counts but took up to 33% longer than Metal progressive. The two references differ by 16.7 MSE for Allegra and 71.8 for blue stones. Both have residual noise and the tracers use different path limits. These timings cover local rendering only. They cannot predict agent cost or performance on other hardware.

Run from the repository root on macOS with Swift and npm dependencies installed.

```sh
cargo build --manifest-path native-agent/Cargo.toml --locked --release --features gpu,metal
node --import tsx benchmarks/denoise/metal-glass.mjs /tmp/metal-glass > /tmp/metal-glass.json
```

## Reviewing local changes

Can a reviewer tell which part changed in a small preview? [Three paired scenes](local.mjs) use new color overrides on existing projects. Each pair uses the same seed before and after at 256 × 192. The reference pair uses 384 random samples without filtering and a separate seed. The local mask includes pixels where at least one reference RGB channel changed by 24 or more on a 0–255 scale. The table reports RGB mean squared error against the edited reference within that mask, averaged over seeds 1, 2 and 3. Lower is better. [All trials](local.json) include whole-frame and edge error and combined render times.

| Edit | Mask pixels | Random, raw | Progressive, guided | Split, guided |
|---|---:|---:|---:|---:|
| Lamp stem | 307 | 379 | 70 | 70 |
| Tray stop | 20 | 678 | 142 | 142 |
| Pendant setting | 42 | 2,280 | 1,439 | 1,258 |

All previews used eight samples. Split sampling and guided filtering lowered local error on the pendant by about 45% against raw, while median time for the pair rose from 210 to 255 ms. Guided filtering can obscure fine highlights. The scenes, small masks and finite references limit generalization.

Three fresh agents each saw one method at seed 1, with anonymous paths and different pair order. They were asked to identify the changed part, location and appearance, with uncertainty allowed. Each identified the lamp stem, tray panel and unchanged lamp control. All located the pendant change near 7:30 but described the jewel as changing color. The edited material belongs to the setting. A visible change can still be misattributed.

### Inspect the strongest difference

A separate [two-revision test](detail.mjs) changes the finish and bevel of another setting, using the [previous pendant brief](../catalog/review-change.txt). Left is earlier. Right is later. The saved frames are 640 × 480. The strongest tile led to the same 64 × 64 region at (440, 296) for each method.

| Saved pixels at 4× | New rays through the same region |
|---|---|
| ![Eight random samples](detail-0.png) | ![16 samples per detail pixel](detail-3.png) |
| Eight samples, split and guided | 64 samples, split and guided |
| ![Eight filtered samples](detail-1.png) | ![64 filtered samples](detail-2.png) |

Four further fresh agents each saw one anonymous pair and were asked what changed and what remained uncertain. All identified a cooler rim or base. Two inferred an earring from the isolated crop. The reviewer of the retraced pair identified the metal change and remained uncertain about geometry. The crop test used a different edit and scale, so these observations do not establish an improvement rate. Use a full view for context and the saved revision for exact dimensions.

To reproduce from the studio root with the release CLI built, run

```sh
node --import tsx benchmarks/denoise/local.mjs .local/local-review
node --import tsx benchmarks/denoise/detail.mjs .local/local-review
```

The published detail images use the release binary. Two additional release retraces of the earlier saved project produced the same SHA-256 as the fresh release reproduction. The reviewer saw a debug retrace that differed in 19 of 524,288 decoded RGBA channels by one level each. This comparison does not establish bitwise equivalence across builds.

### Matched full views and details

Two fresh agents per condition reviewed the same four pairs. Within each condition one saw the order below and one saw its reverse. The full views were byte-identical after decoding across conditions. Each image had the earlier view on the left. The combined layout added a 16-sample detail underneath. The final condition instead supplied complete Rust `sceneDiff` records alongside the full views. The first four reviewers were blind to the edits. The final two received source evidence and were evaluated on interpreting it.

![Setting change shown in context and detail](context.png)

| Expected component and color direction | Full | Full and detail | Full and scene data |
|---|---:|---:|---:|
| Lower-left setting, gold to blue | 0/2 | 1/2 | 2/2 |
| Lamp stem, copper to muted brass | 2/2 | 2/2 | 2/2 |
| Unchanged pendant | 2/2 | 2/2 | 2/2 |
| Top gem, white to pink | 2/2 | 2/2 | 2/2 |
| **Correct judgments** | **6/8** | **7/8** | **8/8** |

I scored the component and approximate direction manually. All errors identified the lower-left gem instead of its setting. All reviewers recognized the control. The descriptive IDs in the source records help identify the parts. This does not establish similar performance with anonymous assets.

| Input | Total tokens per session | Uncached input | Agent seconds |
|---|---|---|---|
| Full | 32,981 / 21,732 | 2,775 / 2,570 | 12.32 / 9.57 |
| Full and detail | 22,316 / 22,315 | 3,175 / 3,168 | 10.45 / 10.30 |
| Full and scene data | 22,098 / 22,095 | 2,775 / 2,773 | 7.63 / 7.34 |

[Session measurements](context-cost.json) include cached tokens and one repeated image view in the first full session. The four visual sessions ran concurrently. The two source sessions ran later. [Separate CLI timings](context-time.json) for the visual inputs ranged from 9 to 13 ms for full views and 321 to 1,064 ms with retracing. Agent seconds exclude image preparation. These are small internal trials. The extra view, session scheduling and caching make a general speed or billing claim unreliable.

For a saved edit, check `sceneDiff.complete` and read the part and field changes first. Use full views to assess composition. Request detail to inspect how the material or edge looks. An incomplete source report needs additional inspection.

Reproduce with the native release binary built with web export, from the studio root.

```sh
node --import tsx benchmarks/denoise/context.mjs .local/context
node benchmarks/denoise/context-cost.mjs .local/context FULL1 BOTH1 BOTH2 FULL2 SOURCE1 SOURCE2
```

For each session, give a fresh medium-effort agent the [review prompt](context.txt), replacing HOME with a private folder holding only 0.png through 3.png. Copy the appropriate views in the table order for suffix 1 and reversed order for suffix 2. For SOURCE, use full views, replace the opening sentence with “Review using images and the following saved scene comparisons.” and append “Comparison records in image order” followed by the four generated JSON records, one per line. Pass the six complete session logs to the second command. It checks image hashes, source record presence and effort, then extracts usage counters. The visual-only runs used 7605f80. Regenerating with 7b88a10 reproduced all eight PNGs exactly.
