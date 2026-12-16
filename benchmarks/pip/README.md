# Pip • one-shot character study

Run `node benchmarks/pip/compare.mjs` from the repository root after `npm ci`. Open `../Pip comparison.html` offline. It embeds the two original PNG files unchanged, orders them by SHA-256 and hides the labels. Select a picture to enlarge it. Record your preference for expression, silhouette, materials, light and adherence to the brief before revealing the engines.

## Method

Two fresh Codex agents inherited the same model and received the identical [art prompt](prompt.txt). Their tool assignments differed. Each wrote one procedural scene script in isolation with no asset downloads, image generation, preview or visual feedback. Both had the same approximate 3,000-token authoring target and a 64 sample ceiling. The setup permitted reading local engine code. I ran the scripts on an Apple silicon Mac. An early invocation of the Agentic3D script during authoring failed validation on zero normals before rendering. The author independently handled the pole normals in its completed script. No failure details or images were sent back to either agent. Both finished scripts produced a 1024 × 1024 image at 64 samples on their first execution after handoff.

This compares end-to-end authoring from one description. Each agent chose geometry, camera, light levels and materials independently. Blender 4.5.3 used Cycles CPU with denoising. Agentic3D used its automatic native backend selection and no denoising. The run does not control for hardware, rendering time or random variation. It cannot rank raw engine speed or isolate renderer quality.

## Rebuild scenes

Use a fresh checkout to keep the reference PNGs intact. These commands overwrite the corresponding results. Blender is only needed to regenerate its entry.

```sh
node --import tsx benchmarks/pip/agentic3d/make.ts
blender --background --factory-startup --python-exit-code 1 --python benchmarks/pip/blender/make.py
node benchmarks/pip/compare.mjs
```

The scripts write editable scene.json and source.blend beside their respective PNGs. Rebuilds may vary by backend and version.

## Review after reveal

My preference was Blender in this pair. Its key and fill keep the eyes and paws legible, with soft highlights on the hat, bag and arms. Agentic3D has distinctive cheek tufts, a clear strap and a strong striped tail silhouette. The cap obscures the eyebrows in shadow, dark areas lose detail, small gold fragments interrupt the cap and the backdrop shows a floor seam. Both poses are fairly static. These observations suggest a follow-up with neutral exposure checks, softer fill, improved surface highlights and a continuous studio sweep. Keep that experiment separate from these originals.

## Rendering follow-up

The [original](agentic3d/result.png), [same lights](agentic3d/fixed.png) and [camera fill](agentic3d/portrait.png) use the same geometry and camera. The follow-up is separate from the one-shot comparison. Run from the repository root to rebuild only the follow-up.

```sh
node --import tsx benchmarks/pip/agentic3d/make.ts --scene-only
node --import tsx benchmarks/pip/quality.ts
```

The first follow-up uses the updated native renderer with filmic mapping and denoising at 64 samples. The second also uses adaptive sampling and the highest-scoring patch from six trials. The benchmark supplies a normalized face region. The [report](agentic3d/portrait.json) preserves the settings, patch, scores and sample counts. These scores measure a lighting target within that region. They do not estimate aesthetic preference.

## Fresh matched trial after the engine changes

Run `node benchmarks/pip/compare.mjs fresh` to create `../Pip round 2.html` from the two new PNGs. The modes `fixed` and `lighting` hold the original Blender image fixed against the two Agentic3D follow-ups.

Two new isolated Codex agents received the original art prompt and the same procedural-only constraints. Each knew its own tool and could use automated lighting search within a six-preview budget. Neither saw a preview or the earlier entries. Both final images used 64 samples at 1024 square. Blender used Cycles CPU, AgX and OpenImageDenoise. Agentic3D used the native auto backend, filmic mapping, denoising and six automated lighting trials metered over an agent-selected rectangle. Each script produced its image on first execution. The agents chose different geometry, pose, materials and camera settings. There is no controlled performance comparison here.

The second Blender figure has a cleaner tail tip and stronger eye highlights. Agentic3D has clearly articulated paws around the letter. The dark patch on the tail tip disappeared in a separate diagnostic render after removing only the supplied normals on surface8. The original submission remains unchanged. The mesh audit found opposing normals on 941 triangles of that asset.

Rebuild with the following commands in a disposable checkout to avoid overwriting the submitted images.

```sh
node --import tsx benchmarks/pip/round2/agentic3d/make.ts
blender --background --factory-startup --python-exit-code 1 --python benchmarks/pip/round2/blender/make.py
node benchmarks/pip/compare.mjs fresh
```

### Inspect and repair the fresh submission

After building round 2, open the isolated workspace created beside the Agentic3D script. These POSIX commands leave both scored submissions intact.

```sh
export AGENTIC3D_HOME="$PWD/benchmarks/pip/round2/agentic3d/.studio"
npm run -s x audit_meshes
npm run -s x audit_meshes '{"changes":{"recomputeNormals":{"surface2":120,"surface7":120,"surface8":120}}}'
npm run -s x render '{"changes":{"recomputeNormals":{"surface2":120,"surface7":120,"surface8":120}},"width":1024,"height":1024,"samples":64,"toneMapping":"filmic","denoise":true}'
```

The three flagged assets had 625, 48 and 941 triangles with opposing normals respectively. All three reached zero after recomputation. In an isolated copy, the temporary render matched the committed render byte for byte and restore recovered the original scene. The [repaired image](round2/agentic3d/repaired.png) is a follow-up outside the one-shot trial.

Run `node benchmarks/pip/compare.mjs repair` to view the normal repair beside the unchanged second Blender image. This comparison uses saved pixels and does not rerun either renderer. Use `fresh` for the unedited second trial.

Run `node benchmarks/pip/compare.mjs review` to build `../Pip review.html` with both second-round originals and the repaired follow-up in a labeled row. All three PNGs are embedded at full resolution.

### Renderer regression check

After the frame preparation changes in `280c168`, I rerendered the saved round 2 scene at revision 3 with and without the three normal repairs, using Metal on M5 Max at 1024 × 1024, 64 samples, filmic tone mapping and denoising. ImageMagick reported zero RMSE for each image against its corresponding saved PNG. The Blender reference remained the submitted render. This checks pixel stability on this machine. It gives no new evidence about authoring success rates or relative speed.

To repeat, copy the closed round 2 workspace into a temporary directory, point `AGENTIC3D_HOME` there and run the render above twice, omitting `changes` for the original. Compare the two returned PNG paths to the corresponding saved images.

```sh
magick compare -metric RMSE benchmarks/pip/round2/agentic3d/result.png "$original" null:
magick compare -metric RMSE benchmarks/pip/round2/agentic3d/repaired.png "$repaired" null:
```

### Two-engine replay at c77fde1

I rerendered the saved round two Blender scene with Blender 4.5.3 LTS and both Agentic3D variants with Metal using the settings above. All three 1024 × 1024 images at 64 samples had zero RMSE against their own references. The review page therefore still shows the current results. This repeated rendering only. The repair used knowledge from the first inspection and stays outside the one-shot score.

To repeat the Blender side from the repository root, use a temporary output directory and compare frame 1.

```sh
out=$(mktemp -d)
blender -b --factory-startup --disable-autoexec benchmarks/pip/round2/blender/pip.blend -o "$out/blender" -F PNG -f 1
magick compare -metric RMSE "$out/blender0001.png" benchmarks/pip/round2/blender/result.png null:
```

### Automatic shading check on the saved submission

The generic planner reproduced the manual repair starting from the checked-in scene JSON. It selected 120° for the three affected surfaces without receiving their IDs. It added zero vertices. On Metal with M5 Max, the check image matched the submitted image and the temporary repair matched the manual follow-up, each with zero pixel RMSE. History contained only initialization and opening the scene. This uses the same authored scene and does not change the one-shot score.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
base=benchmarks/pip/round2/agentic3d
npm run -s open -- "$base/scene.json" >/dev/null
for policy in check repair; do
  npm run -s x render "{\"normalPolicy\":\"$policy\",\"width\":1024,\"height\":1024,\"samples\":64,\"toneMapping\":\"filmic\",\"denoise\":true}" > "$AGENTIC3D_HOME/$policy.json"
  png=$(node -p "require(process.env.AGENTIC3D_HOME+'/$policy.json').png")
  name=result
  if [ "$policy" = repair ]; then name=repaired; fi
  magick compare -metric RMSE "$base/$name.png" "$png" null:
done
npm run -s x history
```

## Round three · no previews

Two isolated agents received the [original prompt](prompt.txt) and produced their own scripts, without previews, downloads, or postprocessing. Each used 1024 × 1024 pixels, 64 samples and denoising. Blender 4.5.3 used Cycles CPU and AgX. Agentic3D used Metal and filmic mapping. Its [automatic repair report](round3/agentic3d/report.json) found no opposing normals. The trial predates the blend shape.

Run `node --import tsx benchmarks/pip/round3/review.ts` from the repository root. Open `../Pip round 3.html` offline and reveal labels after choosing. The companion PNG shows the same pair without labels. The review uses the same [comparison code](../../docs/REVISIONS.md#compare-saved-images) as the gallery command.

<details>
<summary>Recorded judgments and follow-ups</summary>

Both the orchestrator and an independent agent reviewing only the unlabeled PNG preferred A (Blender). The brighter face, eye highlights and more distinct fingers made the expression and grip easier to read. B (Agentic3D) had a detailed winged badge and visible strap, but the toes and fingers blended into their surroundings. Different scene geometry, poses, material choices and renderers all contribute. This one pair cannot isolate renderer quality or establish a speed advantage.

Two separate exploratory edits are outside the trial. The [lighting search](round3/agentic3d/lighting.json) used a manually chosen face region. The [paw study](round3/agentic3d/paws.ts) changes individual parts and compares the renders under the same revised lighting. Neither follow-up contributes to the one-shot result.

</details>

To recreate the editable sources, run these commands in a disposable checkout. They overwrite the saved submissions. Only the Blender benchmark requires Blender.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
(cd benchmarks/pip/round3/agentic3d && node --import tsx make.ts)
blender -b --factory-startup --python-exit-code 1 --python benchmarks/pip/round3/blender/make.py
node --import tsx benchmarks/pip/round3/review.ts
```

### Round three geometry diagnostics

Run the read-only [surface gap tool](../../docs/MODELING.md#measure-the-gap-between-surfaces) against the original Agentic3D scene generated by `round3/agentic3d/make.ts`. The measurements describe specific mesh pairs. They do not indicate whether a gap is visible from the camera, or whether surfaces intersect other parts of the character.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- benchmarks/pip/round3/agentic3d/scene.json >/dev/null
npm run -s x surface_gap '{"first":"forearm_56","second":"mitten_57"}'
npm run -s x audit_gaps - < benchmarks/pip/round3/gaps.json
```

| Surface pair | Closest distance in mm |
|---|---:|
| forearm_56 and mitten_57 | 4.8782 |
| forearm_62 and mitten_63 | 4.6068 |
| digit_59 and envelope_44 | 0.8972 |
| digit_65 and envelope_44 | 0 |
| mitten_57 and envelope_44 | 0 |
| mitten_63 and envelope_44 | 0 |
| boot_14 and porcelain_2 | 0 |
| boot_19 and porcelain_2 | 0 |

Zero means the triangle surfaces touch or cross. These measurements leave the submitted scene and its one-shot judgment unchanged.

The [batch check](round3/gaps.json) uses a 0.1 mm maximum as an illustrative contact tolerance. Three of eight pairs exceed it. Both wrists and one finger need review. Passing the boot checks establishes proximity to the base only. It says nothing about toe definition or the silhouette.

## Round four

Two independent artists used the [same prompt](prompt.txt) and [review protocol](round4/protocol.md). Each reported one successful execution and no previews. Both used 1024 × 1024, 64 samples and denoising. Agentic3D used Metal with filmic mapping. Blender 4.5.3 used Cycles CPU with AgX. The artists chose their own geometry and lights. This comparison tests what the agents produced with each tool. It cannot isolate rendering quality, prove a speed advantage, or measure a specific feature's contribution.

Run `node --import tsx benchmarks/pip/round4/review.ts --reverse` to generate the offline HTML and two anonymous PNG sheets from the committed submissions. Choose before revealing the identities. The second PNG swaps the images without modifying either one.

<details>
<summary>Reveal results and geometry follow-up</summary>

Two fresh reviewers judged the PNGs in opposite orders. Both made the same choices after accounting for the swap.

| Criterion | Both preferred | Visible reason |
| --- | --- | --- |
| Face and appeal | Agentic3D | Confident crooked smile, facial markings and blush |
| Hands and grip | Agentic3D | Distinct fingers held at different heights across the envelope |
| Feet and grounding | Blender | Leg separation and contact shadows, despite simpler feet |
| Composition | Blender | Curling tail and less crowding near the bag |
| Lighting and finish | Blender | Smoother gradients and cleaner highlights |
| Overall | Blender | More cohesive presentation |

A is Agentic3D on the primary sheet. B is Blender. The Agentic3D artist authored separate finger and toe forms and custom indexed assets. The script did not call mesh fusion or use the variable sweep. Visual grip and physical contact also differ. The [gap checks](round4/gaps.json) show both mittens touching or crossing the envelope but several finger surfaces are separated. The distance from mitten44 to sleeve34 is 0.225 mm.

The black patch between the feet prompted a separate test. The shared coin asset had two open 56-edge rims. Closing both with the [generic boundary patch](../../docs/ASSETS.md#closing-open-mesh-boundaries) left zero boundary edges or winding conflicts. With identical render settings the number of pixels with all RGB channels below 20 in the manually selected rectangle x 450–491, y 834–849 fell from 662 of 672 to zero. This fixes the visible opening. It leaves the scored images and original judgment unchanged.

</details>

To regenerate just the diagnostic scene and follow-up, run the following in a disposable checkout. The first script also rerenders the Agentic3D submission. To reproduce the Blender submission separately, run `blender -b --factory-startup --python-exit-code 1 --python make.py` inside `benchmarks/pip/round4/blender`.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
node --import tsx benchmarks/pip/round4/agentic3d/make.ts
npm run -s x audit_gaps - < benchmarks/pip/round4/gaps.json
node --import tsx benchmarks/pip/round4/check-cap.ts
```

### Round four sampling follow-up

With the original Agentic3D scene JSON present, run `node --import tsx benchmarks/pip/round4/sampling.ts`. This creates `../Pip sampling.html` for offline review. It uses the unmodified submission, including the original open pedestal. Both candidates use 1024 × 1024 pixels, Metal, 64 samples, seed 0, filmic mapping and denoising. The reference uses 512 random samples with seed 65535 and the same display settings.

Mean squared RGB error fell from 2.536 to 1.824 with progressive sampling, a 28% decrease. PSNR rose from 44.09 to 45.52 dB. Native tracing took 106 and 112 ms respectively in this single run. The random mode reproduced the original submission's RGB values exactly on the test Mac. This measures convergence within Agentic3D. The blind comparison has not been rescored.

### Renderer follow-up

Run `node --import tsx benchmarks/pip/round4/sampling.ts --compare` on a Metal ray-tracing Mac. This writes PNG and HTML pairs beside the repository. Each pair puts the current progressive render on the left and the saved Blender submission on the right. The first pair, `Pip renderer follow-up`, keeps the original scene. The second, `Pip closed pedestal`, caps both open coin loops in memory. Neither rewrites the submitted files. These are follow-up views outside the blind review.

With shared GGX shading and the [updated path survival rule](../../docs/BENCHMARK.md#multi-bounce-noise), the unchanged scene measured 1.832 MSE with random sampling and 1.232 with progressive sampling against the new 512-sample reference. Closing the pedestal reduced the dark pixel count in the original test rectangle from 592 to zero. The hands and feet retain the original geometry.

### Stance study

Run `node --import tsx benchmarks/pip/round4/stance.ts` on a Metal ray-tracing Mac to write `../Pip stance.html` and `../Pip stance.png`. The script uses an isolated workspace. Both views close the pedestal rims and attach the six toe spheres to the boots while preserving their initial world poses. It keeps the submission unchanged.

The [support tool](../../docs/MODELING.md#check-and-seat-supports) found both boots 0.025 mm below the 0.29 mm pedestal plane. With a 0.001 mm tolerance and an assumed load at XY (0, 0), vertical seating alone gave a −0.0961 mm edge margin. A common horizontal shift of approximately (−0.02648, 0.11305) mm yielded the requested 0.02 mm margin with zero clearance. All eight boot-to-leg and boot-to-toe surface gaps were within 0.001 mm. The assumed load is illustrative. This test evaluates placement and leaves the sole geometry unchanged.

[Round seven](round7/README.md) compares fresh scripts with blind reviews in both orders and separate artist usage counters.

## Head turn and support benchmark

![Pip before, during and after the turn](turn/preview.jpg)

[Movie](turn/turn.mp4) · [Measurements](turn/report.json) · [Lean sample hashes](turn/evidence.json) · [Reproduction script](turn.mjs)

This separate follow-up starts from the round 3 Agentic3D scene. The script binds 61 face, ear and uniform components to the head, raises each boot by 0.37 mm to clear the pedestal and adds two flat pads. An authored turn moves from −8° to 38° of yaw in 100 ms, then eases back. The original one-shot stills and scores remain unchanged.

| Timing strategy | Duration | Source failures at 96 Hz | Refined failures at 192 Hz |
|---|---:|---:|---:|
| Authored | 1.5 s | 5 | 10 |
| Uniform stretch | 1.5625 s | 4 | 8 |
| Local stretch around first failure | 1.5625 s | 0 | 0 |

The original failed on twist at 0.385417 s. The local search stretched a 250 ms interval by 25% after a 12.5% increase failed. Both 96 and 120 fps bakes then passed. The selected 96 fps GLB held all 130 pad points within 0.001 mm and passed the support checks at 48, 96 and 120.32 Hz. A separate Three.js player measured all attachments relative to the head at 376 instants, including between keys. Peak drift was below 0.000001 mm. The uniform candidate failed before export.

The optional `--refine` run compares 64, 80 and 96 fps on that same corrected source with up to four extra keys per rate. See the [nine attempts and selected export options](turn/refinement.json). The 64 fps bake initially failed support and reached 0.242 mm peak vertex error on the trajectory grid. Four extra poses between 0.428 and 0.522 s brought the error to 0.1395 mm and passed the 0.15 mm threshold, 130 contact pins, three support rates and 24 clearance pairs. The regular 96 fps bake reached 0.1198 mm. The selected `refined.glb` uses 105 pose times versus 151, saving 828 bytes on a 3.38 MB model. This search requires additional bakes. The original movie and support proofs still correspond to the regular export.

The [clearance report](turn/clearance.json) measures 24 pairs over 151 poses of the selected GLB. Each candidate must retain at least 0.1 mm between the specified head details and the tail, envelope or mittens. The smallest of 3,624 measurements is 4.869 mm between the muzzle and envelope at 0.542 s. The report includes both nearest points and their triangle indices. The separate Rust interval check cleared all 24 pairs in 3,624 evaluations including the final instant. The 4.869 mm figure is a sampled minimum. Intended joins and unlisted pairs are outside this check.

The assumed 60 g head uses uniform ellipsoid inertia and the remaining 40 g acts at the torso center. The horizontal support model uses a shared friction coefficient of 0.35. Lean checks the first failed source instant and the corresponding corrected pose from neighboring samples. These checks depend on the supplied masses, geometry and motion. They do not establish continuous stability, neck torque or real-world performance. The interval clearance check is numerical and separate from the Lean support proofs.

Run from studio after the rigid build. Omit the optional flags to skip the local Lean installation and movie renderer.

```sh
AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/pip/turn.mjs "../Pip turn" --lean --movie --refine
```

The output includes the editable project, baked GLB, both searches, a force scrubber and measurements. With Lean enabled, it also includes standalone proofs and their input packets.
