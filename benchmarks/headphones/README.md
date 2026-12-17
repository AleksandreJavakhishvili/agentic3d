# Headphones · artist cost and exposure controls

| Agentic3D · full model | Agentic3D · automatic subject | Blender Cycles |
| --- | --- | --- |
| [![Full model](full/result.png)](full/result.png) | [![Subject](subject/result.png)](subject/result.png) | [![Blender](blender/result.png)](blender/result.png) |

Three fresh agents received the same [product brief](brief.txt) and tool-specific setup. All used the same inherited model and reasoning setting. Both Agentic3D artists received the same starter from `npm run -s brief -- benchmarks/headphones/full/make.ts` at f0afdfb. One was instructed to use `autoExposure:true`, one `autoExposure:{objects:'auto'}`. The Blender artist received the background launch command. Each artist chose their own shapes, lighting and camera, with a 1024 square output, 64 samples and one refinement allowed by instruction. Blender used a perspective camera and Agentic3D used orthographic views. The generators and images capture the actual outputs, including flaws.

| Artist | Seconds | Calls | Uncached input | Cached input | Output | Total tokens | Weighted units |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Full model | 93.216 | 6 | 8,615 | 84,748 | 2,828 | 96,191 | 0.03123 |
| Automatic subject | 95.336 | 6 | 8,810 | 85,259 | 2,882 | 96,951 | 0.03175 |
| Blender | 134.549 | 8 | 10,433 | 119,802 | 4,499 | 134,734 | 0.04491 |

The tasks overlapped on one host. Timings include authoring, rendering and review by the artist. [Counters](usage.json) include repeated cached context. Coordination, independent judging and control renders are excluded. The example weights per million tokens are 1 uncached, 0.1 cached and 5 output. These units illustrate relative cost. Neither the runs nor their timings establish typical savings or a general renderer ranking.

## Blind review

Three fresh reviewers saw unlabeled images in the orders below, with each entry appearing once in each position. All ranked the full-model artist first, the automatic-subject artist second and Blender third. Reviewers cited deep navy padding, connected hardware and contact shadows in the first design, along with grain and a relatively flat metal face. They liked the brighter design's mechanical detail but found its finish washed out. Blender's metallic reflections stood out, while the visible floor boundary and apparent gap under one cup hurt catalog readiness. No physical gap measurement was taken.

| Reviewer | A | B | C | Preference | D | E | Matched preferences |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Full | Blender | Subject | A, C, B | Full design relit | Subject design relit | A over D, E over C |
| 2 | Blender | Subject | Full | C, B, A | Subject design relit | Full design relit | D over B, C over E |
| 3 | Subject | Full | Blender | B, A, C | Full design relit | Subject design relit | B over D, E over A |

## Same-scene control

The same reviewers were asked to rank the artist trio first and then inspect two additional images, identify the matching designs and choose the more marketable exposure for each. The reviewers were agents, with related model preferences possible. All three preferred full-model metering on both designs. This does not establish that a darker image wins for other products.

| Design | Full model | Automatic subject | Subject luma, full → auto |
| --- | --- | --- | --- |
| 1 | [Original](full/result.png) | [Alternate](full-subject.png) | 99.05 → 145.60 |
| 2 | [Alternate](subject-full.png) | [Original](subject/result.png) | 84.84 → 144.50 |

The [control script](control.ts) resets starting exposure to zero as in Compose. It runs one native Metal trace per design and develops both options from identical radiance using the [exposure study API](../../docs/LIGHTING.md#compare-meters-in-one-trace). Each original was reproduced with zero different pixels. The [measurements](metrics.json) use the same visible subject pixels within each pair. Automatic metering moved both subjects close to the default target of 145. The reviewers preferred the richer dark upholstery at lower brightness. Automatic backdrop exclusion remains optional.

## Reproduction

Use a disposable checkout with the native renderer and Blender available. The generators overwrite their own result PNGs and write editable scenes locally. From the studio directory run the following.

```sh
npm run rigid:build
for d in full subject; do (cd benchmarks/headphones/"$d" && node --import tsx make.ts); done
(cd benchmarks/headphones/blender && blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python make.py)
node --import tsx benchmarks/headphones/control.ts /tmp/headphones-review
```

Serve this benchmark folder over HTTP to open index.html. The control output folder contains separate wipe reviews and fresh metrics. For new artist tasks, run `node benchmarks/headphones/usage.mjs FULL_LOG SUBJECT_LOG BLENDER_LOG 1 0.1 5` with isolated single-task logs. Publish only aggregates.

## Floor contact

A geometry check after judging found that the first design's trim rings passed 0.182513 mm through the floor. Moving all 107 product objects together by that distance brought both rings to zero clearance. The other design's two lowest surfaces were 0.000030 mm above the floor, within the default 0.001 mm tolerance. No edit was needed there.

The [measurements](clearance.json) cover both Agentic3D designs. The script checks native and WebAssembly agreement, uses the same Rust solver to clip the named contact meshes to the tolerance band and repeats the operation to check for drift. These are static placement checks. The Blender contact was not measured. The original artist renders and scores remain unchanged.

At 0.001 mm tolerance, a vertical load at world XY [0, 0] has 0.0384 and 0.0376 mm of margin respectively. Moving that load 0.1 mm along Y puts it outside both polygons. With 0.01 mm tolerance the wider slices of the curved rims contain both load positions. The Floor contact tab shows four tolerances. This sensitivity limits any inference about actual balance, which also depends on mass distribution and how the rims deform.

After generating both scenes, run `node --import tsx benchmarks/headphones/ground.ts /tmp/headphones-ground` from the studio root on a Metal host. Open `full.html` in the output folder to compare the original with the corrected render. The change is smaller than a pixel at the original camera scale.

## Revision and delivery

Three fresh agents received the same [revision brief](revision.txt) and their own copy of the corresponding original generator. Three further agents repeated that handoff from the same original sources after adding the product export API. Both tools got export hints on the repeat. Each row sums the original artist and **one** revision, with cached input included. The repeated rows share the original creation measurements.

| Workflow | Revision tokens | Combined tokens | Combined seconds | Weighted units | GLB MB |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Full model](revision-full/result.png) | 160,812 | 257,003 | 145.5 | 0.06621 | 8.0 |
| [Automatic subject](revision-subject/result.png) | 158,344 | 255,295 | 157.5 | 0.06786 | 22.8 |
| [Cycles](revision-blender/result.png) | 108,185 | 242,919 | 185.4 | 0.07105 | 4.9 |
| [Full model repeat](repeat-full/result.png) | 99,568 | 195,759 | 133.8 | 0.05465 | 8.0 |
| [Automatic subject repeat](repeat-subject/result.png) | 95,398 | 192,349 | 135.2 | 0.05367 | 22.8 |
| [Cycles repeat](repeat-blender/result.png) | 88,146 | 222,880 | 179.7 | 0.06828 | 4.9 |

Blender used fewer tokens on both revisions alone. Agentic3D used fewer combined tokens only in the repeat. The two repeat generators use the shared product option in place of custom GLB editing. Changes in prompts, model sampling, context and host contention prevent attributing the difference solely to the API. These are different models of headphones and different mesh densities. The earlier blind review covers only the original blue designs. The figures exclude coordination, review and engine development.

Run each generator in its own folder as above. From the studio root run `node benchmarks/headphones/delivery.mjs` to reproduce the [delivery summary](delivery.json) from the outputs and recorded [first](revision.json) and [repeat](repeat.json) counters. Rebuild either counter file with usage.mjs in full, subject, Blender order. The check reads each GLB with glTF Transform and checks height, material references, absence of camera and light definitions, studio material names and approximate contact on both sides using mesh bounds. It also checks editable file presence and PNG resolution. This does not verify material realism, mechanical assembly or balance. Generated editable scenes and GLBs are local build artifacts.

## Lossless geometry packing

The original handoff numbers above remain unchanged. A subsequent engine change shares identical encoded geometry streams. These are measurements from re-exporting the same two repeat scenes, outside the agent timing experiment.

| Source | Before | After | Reduction | Unique streams before → after |
| --- | ---: | ---: | ---: | ---: |
| Full model | 8,009,432 B | 4,699,324 B | 41.3% | 216 → 127 |
| Automatic subject | 22,808,152 B | 14,848,608 B | 34.9% | 534 → 342 |

The Blender repeat GLB was 4,908,732 B. The three designs have different geometry. The viewer reported 460,800, 1,271,592 and 311,144 drawn triangles for full model, automatic subject and Blender respectively. This comparison does not isolate renderer efficiency.

To reproduce the historical baseline, run the three repeat generators with the engine at commit `1fd67db` in a separate checkout. Preserve the resulting scene JSON and GLBs in their corresponding repeat directories when running the current engine. From the studio root run `node --import tsx benchmarks/headphones/packing.ts /tmp/packed-headphones`. The script re-exports the two Agentic3D scenes and compares primitive attribute and index bytes, accessor metadata, meshes, nodes and materials to the inputs. It requires zero glTF validation errors and warnings. See [the recorded results](packing.json). Using newly generated inputs with the current engine tests repeatability and will show no further reduction.

Open `full-3d.html`, `subject-3d.html` or `blender-3d.html` in the output directory for standalone reviews in the same lighting. The Blender review embeds the existing file without conversion.

## Native CLI export

The standalone Rust CLI now loads both editable projects directly. It builds the sweep meshes, shares byte-identical streams, applies the common Rust displacement check and writes the offline review. The [native measurements](native-detail.json) use a delivered height of 200 mm and a 0.1 mm tolerance. The SDK and WebAssembly checks use the same two source scenes.

| Design | Triangles before → after | GLB bytes before → after | Worst displacement | Largest fraction of changed pixels |
|---|---:|---:|---:|---:|
| Full model | 460,800 → 249,856 | 4,783,900 → 2,662,492 | 0.0977 mm | 0.179% |
| Automatic subject | 1,271,592 → 348,904 | 14,754,528 → 3,884,552 | 0.0987 mm | 0.432% |

Each row compares the native exact and reduced files over three Chrome views. Fractions round up and count full-canvas pixels changing by more than 10 out of 255 in any channel. Both reduced files passed GLB validation without warnings or errors. Full-canvas statistics can hide visible changes on small features.

![Reduced headphone model in the offline viewer](native-detail.png)

After building the release CLI and rigid bindings, run these checks from the project root with Chrome installed.

```sh
node --import tsx tools/native-detail-parity.mjs
TEST_NATIVE=native-agent/target/release/agentic3d node --import tsx benchmarks/headphones/detail.ts /tmp/native-headphones
```

## Bounded detail

We compared the same two repeat scenes at full detail and with a 0.1 mm maximum displacement at a delivered height of 200 mm. Both variants use the same lossless packing. The opt-in [Rust grid reduction](../../docs/SHOT.md#bounded-detail-reduction) ran on closed grids, open tubes and material slices. Native and WebAssembly reports agreed. Both reduced GLBs had zero validation errors or warnings.

| Model | Triangles before → after | GLB bytes before → after | Worst displacement | Median open before → after | Median redraw before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Full model | 460,800 → 249,856 | 4,699,324 → 2,627,056 | 0.0977 mm | 252.30 → 177.45 ms | 0.7 → 0.6 ms |
| Automatic subject | 1,271,592 → 348,904 | 14,848,608 → 3,954,048 | 0.0987 mm | 557.65 → 222.80 ms | 1.0 → 0.8 ms |

[Image measurements](detail.json) cover the initial view and two matching camera drags per design. Across these six full-canvas comparisons, at most 0.44% of pixels changed by more than 10 out of 255 in any RGB channel. Background contributes unchanged pixels. No close-up or appearance guarantee follows from these measurements.

[Opening time](open.json) runs from local file navigation to the first rendered frame with a synchronous one-pixel readback. A warm Chrome process opened fresh pages six times per file in alternating order after a warm-up pass. [Redraw time](redraw.json) uses 60 measurements per file across two pages, changing environment rotation after six warm-up draws on each. It includes event dispatch, rendering and a synchronous readback. The 800 × 685 canvas used Chrome on an Apple M5 Max. Opening improved here. Redraw medians differed by only 0.1–0.2 ms. Earlier runs were mixed, so this does not establish a consistent redraw improvement. These timings do not measure offline ray tracing, frame rate or Blender performance.

The [earlier closed-grid run](closed-grid/detail.json) at commit 989b11e produced 345,600 and 381,672 triangles. Open tube reduction saved another 95,744 and 32,768 triangles respectively at the same tolerance. Its maximum pixel change fraction above the threshold increased from 0.31% to 0.44%. The previous [open times](closed-grid/open.json) and [redraw times](closed-grid/redraw.json) were collected separately.

After building the native and WASM modules and generating both repeat scenes, run from the studio root with Chrome installed

```sh
node --import tsx benchmarks/headphones/detail.ts /tmp/headphone-detail
node benchmarks/headphones/open.mjs /tmp/headphone-detail
node benchmarks/headphones/redraw.mjs /tmp/headphone-detail
```

Open the emitted `full-exact.html`, `full-light.html`, `subject-exact.html` and `subject-light.html` to review the exported assets. Use wireframe to see the retained geometry.

## Design through animated delivery

Two fresh agents received the [same turntable request](spin.txt) on copies of their own revised product. The Agentic3D side used the studio's glTF Transform dependency. The Blender side used Blender Python, patched binary data and checked the animation in Blender. These measurements predate the built-in product turntable option. They measure workflow time including verification by each artist. They exclude orchestration, independent auditing, human review and time between stages.

| Stage | Agentic3D full model | Blender |
| --- | ---: | ---: |
| Initial design | 93.216 s · 96,191 tokens | 134.549 s · 134,734 tokens |
| Client revision | 52.273 s · 160,812 tokens | 50.866 s · 108,185 tokens |
| Animation | 39.528 s · 46,804 tokens | 55.314 s · 62,583 tokens |
| Sum | 185.017 s · 303,807 tokens | 240.729 s · 305,502 tokens |

This single path used 23% less summed agent time and 0.55% fewer tokens on Agentic3D. The example weights give 0.08222 vs 0.09264 units, driven mainly by fewer output tokens. Actual billing is unknown. This is one exploratory combination of the full model, first revision and animation. Neither the alternate subject nor the independent repeat revision is a sequential stage. Designs differ and no blind quality parity test was performed. Repeat with new briefs and equal acceptance criteria before generalizing.

To replay, generate the revision products as above and copy each revision's product.glb to its corresponding spin directory. From spin-full run `AGENTIC3D_HOME=$(mktemp -d) node --import tsx spin.ts`. From spin-blender run `blender -b --factory-startup --python-exit-code 1 --python make.py`. From the studio root run `node benchmarks/headphones/project.mjs` to regenerate [the report](project.json). The independent Three.js loader compares materials, indices and attributes, and checks every visible mesh's world matrix against the bounds-centered rotation at 97 times including the seam. This audit assumes untextured single-primitive meshes in original traversal order.

Use the timed usage reader in tools/agent-cost.mjs for each isolated session. Keep only numeric measurements and model ID. If a stage needs several attempts, supply an array in chronological order for that stage and artist, including rejected attempts with complete counters. Missing or aborted sessions need separate accounting before claiming a complete cost.

### Replay the revision as one product delivery

Run `node --import tsx benchmarks/headphones/deliver.mjs` from the studio root after building the native kernels. The script regenerates the original full model in a fresh temporary workspace, saves that design as a revision and calls [deliver_product](../../docs/MODELING.md#deliver-a-product-revision) once. It prints the output folder. Open its review.html to orbit the exported model.

The forest and champagne example requires both trim rings to touch. It corrected 0.182513 mm of penetration. A separate glTF reader checked the 200 mm height, 107 mesh instances, omitted floor and one animation. This scripted example exercises the workflow without measuring agent tokens. Keep it separate from the historical artist comparison.

The delivery audit measured 460,800 indexed triangles across 107 instances, zero clearance at both required contacts and a four-second loop. The example also checks height with glTF Transform's bounds routine against the Rust result. Both paths use the same GLB decoder.
