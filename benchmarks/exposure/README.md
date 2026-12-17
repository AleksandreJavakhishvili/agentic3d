# Single-trace exposure study

From studio run `node --import tsx benchmarks/exposure/review.ts` on a Metal Mac or add `--cpu`. The script writes PNGs, editable JSON scenes and offline before/after comparisons beside the repository. It renders a separate unmetered control for display. The metered call itself uses a single trace. Both use 64 progressive samples, denoising and filmic output at 1,024 pixels high. The study used the default target of 145. The portrait excludes the backdrop and plinth parts 1–3 from metering. Other scenes use the entire model. All geometry, light sources and camera parameters stay fixed within each pair.

| Model | Width | Exposure before → after | Mean luma before → after |
| --- | ---: | ---: | ---: |
| Pip | 1024 | 0 → 2.0625 | 84.2 → 144.1 |
| Lamp | 1024 | 0.65 → 1.75 | 108.4 → 144.3 |
| Allegra | 1536 | 1.2 → −0.375 | 203.2 → 143.5 |
| Carriage | 2048 | 0 → 2.4375 | 75.9 → 144.9 |

[Metal measurements](metal.json) show zero clipped pixels within each final mask. This says nothing about pixels outside the mask or whether the chosen brightness suits the subject. Allegra still falls short of the requested contrast of 45.

## Follow-up review

Run `node --import tsx benchmarks/exposure/pair.ts` to view the preserved [metered portrait](portrait.png) alongside the original Blender result. Two new agent reviewers independently evaluated anonymous side-by-side sheets in opposite orders with the original art prompt. Both favored Agentic3D for face, grip, stance and overall. Both favored Blender for lighting and materials, citing cleaner surfaces, highlights and fewer seams. Framing split.

This compares the revised filter and automatic exposure against an unchanged Blender image. The original [round six](../pip/round6/README.md) remains the one-shot comparison. Different reviewers and two engine changes prevent attributing the preference shift to exposure alone. No fresh authoring or token comparison was made.

## Studio lighting search

Run from the repository root on a Metal Mac. The output directory receives four interactive comparisons, four PNGs, the winning scene files and the preview gallery. Pass `--cpu` to use CPU tracing.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
node --import tsx benchmarks/exposure/studio.ts > "$AGENTIC3D_HOME/results.json"
```

The search uses the same masks as the exposure study. Each preview is 256 pixels tall with 32 samples. The eight candidates include the original and its metered exposure, followed by six camera-relative panel arrangements. The control is the best preview retaining the original lights. The [earlier Metal run at daf4dc8](studio-metal.json) compares the control and winner again at 1,024 pixels tall with 128 samples and no further edits. Both use filmic output, progressive sampling and denoising.

| Subject | Selected arrangement | Final contrast | Final score |
| --- | --- | ---: | ---: |
| Pip | Left strip | 51.3 → 53.2 | 98.26 → 97.87 |
| Lamp | Left strip | 47.1 → 51.8 | 99.65 → 99.76 |
| Allegra | Right side light | 33.0 → 52.4 | 90.01 → 99.05 |
| Carriage | Original lights | 56.4 → 56.4 | 95.89 → 95.89 |

Allegra exceeded the contrast target of 45 with one clipped pixel among 411,882 metered pixels. Pip's preview advantage reversed when the larger image moved farther from the target mean luma. These scores measure brightness, contrast, clipping and shadow shortfall. They cannot establish aesthetic preference or one-shot authoring quality.

### Final-quality selection

The current script calls `optimize_lighting` with `verify.alternatives` set to six. It checks every final PNG against the returned metrics using a freshly rasterized mask. The [Metal results](verified-metal.json) include the preview scores, full-size measurements and image hashes. For each scene the search used seven preview traces and seven final traces. Each original exposure pair shared a trace at its own resolution.

| Subject | Preview pick at final quality | Verified pick | Score before → after |
| --- | --- | --- | ---: |
| Pip | Left strip | Original lights with metered exposure | 97.87 → 98.26 |
| Lamp | Left strip | Left side light | 99.76 → 99.91 |
| Allegra | Right side light | Right side light | 99.05 → 99.05 |
| Carriage | Original lights with metered exposure | Left strip | 95.89 → 97.05 |

The HTML pairs show the preview pick and verified pick at final quality. Where they agree, the left image uses the original lights with metered exposure. The default verification budget checks only one changed rig, so it can miss a lower-ranked preview that wins at final quality.

## Native delivery

The [Rust results](native.json) use one trace per request at 384 × 256, 32 progressive samples, guided denoising and filmic tone mapping. Each row reports mean luma over the selected pixels on a 0–255 scale.

| Subject | Target | Initial EV | Selected EV | Initial mean | Final mean |
| --- | ---: | ---: | ---: | ---: | ---: |
| Allegra | 145 | 1.2 | −0.375 | 203.90 | 144.17 |
| Allegra, brighter | 185 | 1.2 | 0.625 | 203.90 | 184.45 |
| Animation at 1.25 s | 145 | −3.375 | 2.5 | 11.65 | 144.82 |
| Porter winning replay | 145 | 0 | 2.9375 | 54.32 | 144.63 |

| Authored | Default target | Brighter target |
| --- | --- | --- |
| ![Authored silver ring](allegra-before.png) | ![Ring at target 145](allegra-metered.png) | ![Ring at target 185](allegra-bright.png) |

The default darkens the silver. Try 185 for a lighter catalog look. These measurements test exposure control and reproducibility. They do not measure aesthetic preference or optimize light placement.

Run from the repository root. The study checks the default bundles against their reopened file hashes and checks the brighter target within three luma units. The separate parity script compares five masks and exposure choices with the TypeScript implementation.

```sh
cargo build --locked --release --features gpu --manifest-path native-agent/Cargo.toml
node benchmarks/exposure/native.mjs /tmp/agentic3d-exposure
node --import tsx tools/native-meter-parity.mjs
```
