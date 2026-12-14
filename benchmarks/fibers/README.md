# Surface fiber study

From the studio directory run `node --import tsx benchmarks/fibers/review.ts` on Metal or append `--cpu`. The script writes a blind review HTML file, editable scene JSON, the coated PNG and a GLB beside the studio folder.

The control is the [continuous sweep](../sweeps/README.md) from Pip round six. Both images use the same geometry under the coat, camera, exposure, materials, panel lights, progressive sampling, filmic development and denoising at 1024 square and 64 samples. The added geometry uses 48,400 strands across seven sweep sections and both ellipsoids at the tip. Each comb follows its section's end-to-end direction. The ellipsoids use the last direction in their own local coordinates.

The added 484,000 triangles break up the silhouette and darken the bands through self-shadowing. This also adds visible texture noise and can make the tail look different from the rest of the smooth character. The GLB passed validation without warnings or errors. This is a follow-up on an existing submission. It does not change the original artist scores, measure a new agent's cost or establish a preference over another renderer.

## Recipe and baked storage

The script evaluates both representations, checks every triangle index and rejects vertex differences of 0.00000001 mm or more. On the Metal study, the largest world-space vertex difference was 2.46 × 10⁻¹⁴ mm.

| Compact scene JSON | Bytes |
| --- | ---: |
| Original continuous sweep | 53,180 |
| With nine live layers | 54,902 |
| With baked assets | 27,570,568 |

The live project adds 1,722 bytes. Both representations still render 484,000 additional triangles. In a comparison with the previous baked PNG, 41,409 channel values differed by up to 7 levels out of 255. The geometry check does not imply pixel equality or faster rendering.

Run `uv run benchmarks/cost/discovery.py fibers` to reproduce the [serialized token counts](../cost/fibers.json) without rendering. Using o200k_base, the entire scene takes 20,394 tokens before adding fibers, 21,084 with the live layers and 12,609,210 with baked assets. The nine recipes alone take 687 tokens. These are payload sizes if an agent reads that JSON in full. An agent using selected fields can avoid reading full meshes in either workflow. No model ran during this measurement.

## Contact and appearance review

After generating the original, run `node --import tsx benchmarks/fibers/contact.ts` with the same backend flag. It writes Pip contact PNG, GLB, scene JSON and an offline comparison beside the studio folder. The original remains available.

The pedestal top lies at Z 7.125 mm. Both soles extended 0.725 mm below it. 78 tail tips crossed the plane by up to 0.7514 mm. The support tool seats both soles and a local plane compresses intersecting strands. The script checks all sole and tail vertices. Both soles and two coat layers now touch the plane with zero vertices below tolerance.

The image also moves the cap trim, adds short facial fibers and raises sampling to 192. This comparison combines art and engineering changes. The original grip still intersects the envelope. Hair can grow inside the torso and adjacent tail solids. Toes remain above the pedestal and the rounded soles have limited contact area. No static placement check establishes dynamic balance.

The visual reviewer preferred the more coherent face and tail texture and continuous badge wings. The chin and temples picked up a ragged fringe. Ear borders and cheek transitions remain abrupt. This was a labeled comparison by one reviewer.

## Avoiding solids in the tail

Run `node --import tsx benchmarks/fibers/contact.ts --avoid` after the contact pass, using the same backend. It exports Pip groom PNG, GLB, JSON and an offline comparison. The only scene change from Pip contact is the list of avoided solids on four tail layers.

The test checks triangle gaps and independently classifies every strand against the face planes of each convex ellipsoid. All seven vertices must be inside for a strand to count as buried. A strand may be inside two overlapping parts, so the rows should not be summed.

| Layer | Solid | Buried before | Buried after | Minimum surface gap after (mm) |
| --- | --- | ---: | ---: | ---: |
| coat0 | torso part28 | 773 | 0 | 0.01766 |
| coat6 | tip part12 | 1,518 | 0 | 0.02045 |
| coat6 | tip part13 | 584 | 0 | 4.62292 |
| coat7 | tip part13 | 370 | 0 | 0.03282 |
| coat8 | tip part12 | 2,003 | 0 | 0.02232 |

The conservative filter removes 7,514 candidates including partial crossings and nearby misses. Bounding each entire strand with one box removed 8,264 and left a visible notch. Subdividing ambiguous sections recovered 750 strands. The filtered GLB shrank from 14,475,656 to 13,393,636 bytes. Both passed validation without errors or warnings. The visual effect is subtle. The test covers only the five listed pairs at rest. It leaves the envelope grip, facial seams and other interactions unchanged.
