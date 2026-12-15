# Faceoff · independent character authoring

Two fresh agents using the same inherited model and reasoning setting each received the [same brief](brief.txt). Both started at the same time with no conversation history. Only the tool launch instructions and isolated output paths differed. Each artist had to create both adult boxers, choose the camera and lighting, render the portrait, and deliver a scene and generator. Each could review up to two drafts within a 12-minute allowance. These were instruction limits, with no hard timeout. Neither artist received follow-up guidance.

This tests a complete creation workflow. The art direction, geometry, lighting, samples and shaders can vary. A separate [renderer control](../cost/README.md#ringside-renderer-control) fixes the geometry. The two experiments answer different questions.

## Review protocol

From the studio root run `node --import tsx benchmarks/faceoff/review.ts /tmp/faceoff`. Open `review.html` for side-by-side or wipe review. Order is determined by the SHA-256 digests of the two PNGs. Pass `--reveal` to print the assignment and checksums. Each image must be 1280 × 800. Pixel differences are descriptive only.

Two independent reviewers see the creative brief and the unlabeled images in opposite orders. They choose A, B or tie for each criterion and overall, citing visible evidence. Overall preference is a separate judgment. Reviewers receive no generator, engine names, process timings or cost figures. Subjective judgments on one pair cannot establish the general superiority of an engine.

| Criterion | What to inspect |
| --- | --- |
| Anatomy | Shoulder and neck transitions, arm lengths and joint continuity |
| Face | Eyes, expression, identity and hair |
| Guard | Gloves, tape, contact, overlaps and credible pose |
| Materials | Skin, hair, fabric and leather response |
| Lighting | Depth, silhouette, exposure and separation |
| Composition | Two distinct fighters, framing, setting and brief fit |
| Realism | Overall visual plausibility and distracting artifacts |

## Results

| A · Agentic3D | B · Blender 4.5.3 |
| --- | --- |
| [![Agentic3D portrait](agentic3d/hero.png)](agentic3d/hero.png) | [![Blender portrait](blender/hero.png)](blender/hero.png) |

Both reviewers preferred Blender overall. Both picked Blender for anatomy, material variation, lighting and realism. They cited shoulder transitions, skin texture and stadium depth. Both preferred Agentic3D for glove construction, guard placement and composition. Faces split. The first reviewer chose A for distinct silhouettes, the reversed-order reviewer chose B for facial hair and expressions. Both images retain stylized proportions.

| Artist task | Elapsed | Calls | Uncached input | Cached input | Output | Total tokens | Example weighted units |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Agentic3D | 625.213 s | 40 | 58,724 | 1,710,446 | 23,364 | 1,792,534 | 0.34659 |
| Blender | 587.864 s | 34 | 42,188 | 1,101,755 | 22,743 | 1,166,686 | 0.26608 |

Elapsed time covers task start through completion, including modeling, two draft reviews each and final rendering. Tasks ran concurrently on one machine. The agents chose 256 samples for Agentic3D and a 96-sample adaptive ceiling for Cycles. Total tokens include repeated cached context. The [aggregate counters](usage.json) exclude orchestration and review. Example weights per million are 1 for uncached input, 0.1 for cached input and 5 for output. These are illustrative units, not an invoice. Run `node benchmarks/faceoff/usage.mjs AGENTIC_TASK.jsonl BLENDER_TASK.jsonl 1 0.1 5` with two complete private logs. Only aggregates should be published.

## Reproduction

Run in a disposable checkout from the studio root with native renderers built and Blender available as `blender`. The generators overwrite the hero PNGs. The large editable scene files are generated locally and excluded from Git. Both saved scenes reopened successfully in the original trial.

```sh
(cd benchmarks/faceoff/agentic3d && AGENTIC3D_HOME=$(mktemp -d) node --import tsx make.ts)
(cd benchmarks/faceoff/blender && blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python portrait.py)
```

## Follow-up surface study

After reproducing the Agentic3D scene, run `node --import tsx benchmarks/faceoff/grain.ts ../Ringside/grain` on a Metal host. The study renders a baseline and a second image with procedural grain on both skin materials. Open the generated `review.html` and reveal the labels to check image order. The original camera, lights, geometry, exposure and 256-sample settings are fixed. This is an engineering follow-up excluded from the artist scores and token counts. The highlights on the shoulders break up, while the proportions, hair and silhouettes remain unchanged.

The same script also renders `focus.png` and `focus.html`. The SDK locates the two pupil meshes and calculates focus from their joint depth range at a 3.6 mm aperture. The study keeps the textured skin in both frames. At 800 pixels high the predicted maximum geometric blur on the pupil meshes was 0.59 pixels. The softened light banks and some foreground glove softness are effects of sampling the lens.

## Guided hair study

The follow-up script also writes `hair.png` and `hair.html`. The [portrait adapter](hair.ts) recovers 815 swept centerlines and 2,920 short guides from the original artist's mesh layout. It replaces the thick swept sections and shrinks the original short curls into an undercoat. The engine generates 8,965 swept strands and 17,520 short strands. A lighter accent material on some swept strands helps separate them. The shot and skin settings are unchanged from the focus study. This study changes hair geometry and hair materials together. Some bands remain visible in the swept style. These are static grooms.
