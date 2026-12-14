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
