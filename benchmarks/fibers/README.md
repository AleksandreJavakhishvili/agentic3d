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

## Fitting the envelope

From the studio folder, run `node --import tsx benchmarks/fibers/grip.ts` after generating Pip groom. Use `--cpu` for the CPU renderer. The script writes Pip grip PNG, JSON, GLB and an offline comparison beside the studio folder. The camera, lights and envelope stay fixed.

The original points (−17, −29, 49) and (19, −29, 49) mm were each inside the paper, a wrist cap and a front paw. The script uses [sampled subtraction](../../docs/MODELING.md#cutting-a-recess-or-through-slot) to leave recesses for the envelope and its raised folds. Separate arm and paw meshes retain their materials. Each output has one connected surface. The two points remain in the paper and lie outside both fitted grips.

| Output | Grid step (mm) | Requested cutter expansion (mm) | Nearest envelope detail | Measured minimum gap (mm) |
| --- | ---: | ---: | --- | ---: |
| Left arm | 0.3923 | 0.26 | part76 | 0.2017 |
| Right arm | 0.3923 | 0.26 | part83 | 0.1511 |
| Left paw | 0.2083 | 0.12 | part72 | 0.0920 |
| Right paw | 0.2083 | 0.12 | part72 | 0.0588 |

The first run missed the end of a fold (part83) that intersected the right paw. Testing all 25 paper components against all four outputs caught it. The final run passed all 100 gap and containment checks, verified that the arm and paw surfaces meet at both wrists, and produced a GLB with zero validation errors or warnings.

The front view changes little. The static pose leaves a small air gap. It establishes neither pressure nor grip strength. The sampled meshes increase scene JSON from 56,829 to 14,411,622 bytes. Keep the source and script for compact edits. Use selected scene fields when inspecting baked results.

## Editable grip

After the baked grip run, repeat with `node --import tsx benchmarks/fibers/grip.ts --editable`. Use the same backend. The script saves Pip editable JSON, PNG, GLB and the visual comparison against Pip groom. It checks exact equality of all model objects and meshes against the baked file and again after a JSON round trip. It repeats the envelope and wrist checks.

| Compact JSON | Bytes | Serialized tokens |
| --- | ---: | ---: |
| Baked grip | 14,411,622 | 6,641,306 |
| Editable grip | 61,297 | 23,365 |

Run `uv run benchmarks/cost/discovery.py grip` to reproduce the [counts](../cost/grip.json) with o200k_base. The four recipes alone use 1,980 tokens. Full file sizes do not measure billed agent usage. Selected field reads can avoid sending either full project.

On the Apple silicon test host, one run took 1,804 ms to evaluate the editable scene from memory, 252 ms to parse and evaluate it again with cached meshes, and 378 ms to parse and evaluate the baked scene. These single observations exclude recipe creation, rendering and disk reads. A new CLI process pays the initial rebuild cost.

The GLB files were byte-identical and the editable export passed validation with zero errors and warnings. The final Metal image differed from the baked render by one level in 167 channel values. All triangle indices, coordinates, normals, transforms and material assignments were identical. This comparison tests representation and storage, with no claim of improved visual quality.

## Strand dynamics

Generate `../Pip fibers.json` using the study above, then run `node --import tsx benchmarks/fibers/dynamics.ts --render` to create `../Pip dynamics.json` and a Metal still at one second. Add `--cpu` for CPU rendering. Omit `--render` for timing alone. [Brush](../../docs/MODELING.md#strand-dynamics) separately tests a moving carrier.

The nine existing tail layers keep their seeded geometry. Each uses an 18 Hz restoring spring and damping of 18 per second. Before batching, three separate Node runs on the development Mac took 1.480, 1.517 and 1.498 seconds for 120 native world steps at 120 Hz. The median total was 1.498 seconds for one simulated second. This excludes initialization, mesh extraction and rendering. All three runs measured a maximum tip displacement of 0.812 mm after one second. The full 48,400-strand setup missed the real-time budget. This checks gravity response on a stationary character and does not test grooming quality, moving obstacles or individual hair contact.

### Batched strand integration

The solver stores positions as 64-bit floats and runs each constraint pass on blocks of 32 independent strands. It reuses world-space roots, normals and rest targets while the source transform stays unchanged. It still integrates every strand and performs four correction passes plus a final length projection.

Run the following from the studio directory after generating `../Pip fibers.json`.

```sh
node --import tsx benchmarks/fibers/dynamics.ts --verify
node --import tsx benchmarks/fibers/dynamics.ts --sample
```

The verification hashes every XYZ component of each strand vertex on all 120 ticks in three scenes. Pip uses nine tail layers, Brush translates, and a second Brush adds rotation. The [recorded SHA-256 digests and timings](dynamics.json) use Node 24.22.1 on an Apple silicon Mac. All three hashes matched the original solver from commit `38172e5` on the same machine. The digests use host-order Float64 bytes. A different runtime, input or math library can change low-order bits. Compare the same input and environment across revisions when investigating a mismatch.

The sampling benchmark records wall time in milliseconds. `totalMs` measures 120 calls to `world.step()`. `meshMs` measures geometry extraction for all layers every fourth tick. `combinedMs` adds the two timings within each run. They exclude scene loading, initialization, GPU uploads and rendering. Each comparison uses five fresh Node processes per version, alternates which version runs first and uses the same benchmark script and source file for both versions.

| Median time for one simulated second, concurrent CPU load | Original | Batched |
| --- | ---: | ---: |
| Solver | 2,278 ms | 1,507 ms |
| Solver plus 30 mesh samples | 2,516 ms | 1,711 ms |

The machine ran other CPU-intensive tasks during this series. Combined times varied from 1.29 to 8.08 seconds for the batched solver. In a separate lighter-load run, the batched solver took 797 ms plus 101 ms for mesh extraction. The latter run reached the one-second compute budget. Neither measurement establishes a sustained interactive frame rate. Pip's carrier was stationary. The moving brush comparisons check coordinates only.

### Within-layer contact

Run `node --import tsx benchmarks/fibers/brush.ts --contact` for a separate Brush Contact scene, still and animated GLB. Add `--movie` to render video. The [verification guide](../../verification/README.md) describes the independent collision checks.

On a native 1,152-strand run, 1,147 strands received a correction in the final substep of tick 20, 1,149 at tick 37 and 1,151 at tick 144. Mean tip X offsets were −1.828, +2.117 and +0.011 mm respectively. These counts measure solver work. They cannot certify that all penetrations were removed.

One local timing of 144 calls to `world.step()` took 13.38 seconds with contact and 0.059 seconds without, excluding initialization and output. The test suite was running concurrently. Treat dense contact as an offline feature for now. The [default path](#batched-strand-integration) keeps contact disabled.

## Residual strand overlap

Run these commands from studio. The first uses the built-in brush. The second reads the scene written by the strand dynamics benchmark. The script enables self-collision for each dynamic layer in memory and compares two solver budgets from the same initial state.

```sh
node --import tsx benchmarks/fibers/overlap.ts - 37
node --import tsx benchmarks/fibers/overlap.ts "../Pip dynamics.json"
```

| Fixture | Tick | Pass limit | Overlapping link pairs | Largest squared deficit (mm²) |
| --- | ---: | ---: | ---: | ---: |
| Brush | 1 | 4 | 577 | 0.015835 |
| Brush | 1 | 12 | 334 | 0.000150 |
| Brush | 37 | 4 | 3,756 | 0.055559 |
| Brush | 37 | 12 | 3,471 | 0.046889 |
| Pip | 1 | 4 | 8,408 | 0.006017 |
| Pip | 1 | 12 | 4,139 | 0.000681 |

Pip started with 14,923 overlapping link pairs across nine layers. Local elapsed time through the initial and first tick inspections was 1.91 s at four passes and 4.45 s at twelve. Timings include diagnostic scans and vary with machine load. Later ticks can diverge because earlier corrections change the motion. Increasing the budget does not guarantee monotonic improvement.

These counts measure [tapered collision proxies](../../docs/MODELING.md#strand-dynamics) within each layer. Root rings in the visible mesh are wider. The test excludes contacts between layers and visual compression. It cannot certify a clear rendered surface.

## Contact across moving layers

From studio, run the following commands to write an editable scene, close-up still, animated GLB and one-second MP4 beside the studio folder and measure residuals on Pip. The second command requires the scene produced by the dynamics benchmark.

```sh
node --import tsx benchmarks/fibers/brush.ts --paired --movie
node --import tsx benchmarks/fibers/overlap.ts "../Pip dynamics.json" --group
```

[Opposing brushes](../../examples/paired-brush.ts) places 96 coarse and 96 fine strands on two pads sliding in opposite directions. The still shows tick 20. At tick 30, 24 coarse and 22 fine strands received corrections in the last substep. Both layer summaries reported the same 14 remaining link pairs. At tick 60 the pads had passed each other and no pairs remained. Add `--rapier` to the first command to drive the carriers through the other backend. Both use Agentic3D's strand solver.

To stop on the first completed tick with a residual of at least 10⁻⁶ mm², run these commands from studio after producing the example. This stopped at tick 18 in the native run. The worst overlap paired fine link 141 with coarse link 103.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- "../Opposing brushes.json" > /dev/null
  npm run -s x simulate '{"steps":60,"stride":60,"stop":{"kind":"strandOverlap","entity":"fine","atLeastMm2":0.000001},"capture":true}'
)
```

For Pip, `--group` enables both kinds of contact on all nine dynamic layers in memory. Counts include each shared pair once. The within-layer run above had no way to observe the extra 2,960 initial cross-layer overlaps.

| Tick | Pass limit | Across layers | Within layers | Total |
| --- | ---: | ---: | ---: | ---: |
| 0 | Either | 2,960 | 14,923 | 17,883 |
| 1 | 4 | 1,731 | 8,320 | 10,051 |
| 1 | 12 | 1,060 | 4,296 | 5,356 |

For groups of at least 2,048 links, the sweep groups 32 consecutive candidates into a bit mask. Quantized bounds on the other two axes discard blocks or individual links that cannot overlap. Surviving links keep their original order and still undergo the exact same floating-point bounds and tapered contact tests. The [regression test](../../tests/strands.test.ts) compares reports and geometry against a direct sweep over 32 moving ticks, including a partially filled final block. The 48,400-strand Pip first tick at four passes produced matching geometry and summary hashes with and without masks. One local comparison including inspection and hashing took 6.54 s without masks and 1.32 s with them. CPU load and layout affect timing.

## Continuous strand contact

The [two-strand regression](../../tests/strands.test.ts) moves the middles from −0.5 and +0.5 mm to the opposite sides during one tick. With radii of 0.15 mm at each middle, first contact occurs at (1−0.3)/2 = 0.35 of the tick. Endpoint testing reported no contact. Both native and Rapier carriers with strand CCD retained center ordering and reported fraction 0.35000002.

Reproduce the budget comparison, render a separate 12-pass example and stop at its first sweep from studio.

```sh
node --import tsx benchmarks/fibers/sweep.ts
node --import tsx benchmarks/fibers/brush.ts --paired --ccd --movie
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- "../Opposing brushes CCD.json" > /dev/null
  npm run -s x simulate '{"steps":60,"stride":60,"stop":{"kind":"strandSweep","entity":"fine"},"capture":true}'
)
```

The native run stopped at tick 8, fraction 0.597699. Five swept corrections occurred and no endpoint overlaps remained on that tick. The simulation and replay tests use the same stop even when the watched layer relies on the other layer to enable CCD.

| Mode | Pass cap | Swept corrections | Search limits | Peak endpoint squared deficit (mm²) | Local time (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Discrete | 4 | 0 | 0 | 0.004705 | 62 |
| Swept | 4 | 4,918 | 0 | 0.022652 | 96 |
| Swept | 8 | 6,388 | 2 | 0.004988 | 140 |
| Swept | 12 | 7,172 | 0 | 0.000799 | 166 |
| Swept | 16 | 7,929 | 0 | 0.000000365 | 208 |
| Swept | 32 | 7,885 | 0 | 0 | 238 |

These are 120 ticks of the paired brushes, with one side counted to avoid duplicates. Timing includes inspections and varies with CPU load. One physical impact can produce multiple sweep corrections. Measuring only endpoint overlap can reward missed crossings. At four passes, swept motion produced more endpoint overlap than discrete motion. The example uses twelve passes as a compromise. A zero endpoint deficit does not establish continuous separation of rendered geometry.

The search bisects uncertain intervals up to depth 24 and 256 midpoint evaluations per candidate link pair. It uses the earliest sampled overlap found when limited and reports the incomplete search. An unresolved interval without a sampled hit can miss contact. The [verification notes](../../verification/README.md#moving-strand-checks) describe the mathematical scope.

## Carrier reaction

Run `node --import tsx benchmarks/fibers/reaction.ts` from the studio directory. Two 10 g pads carrying 96 strands each coast past one another for 40 ticks in zero gravity. The rigid colliders ignore one another. The coarse layer has three times the mobile node mass of the fine layer. Both runs use swept contact.

| Backend | Fine node mass | Lower final vx (mm/s) | Upper final vx (mm/s) | Swept corrections |
| --- | --- | ---: | ---: | ---: |
| Native | Feedback off | 80 | −80 | 3140 |
| Native | 1 mg | 65.914 | −64.605 | 2715 |
| Rapier | Feedback off | 80 | −80 | 3155 |
| Rapier | 1 mg | 65.170 | −63.814 | 2810 |

With feedback enabled, these results include both attachment loads and first-pass impacts. Earlier runs at commit `900b2a9` included only the latter and finished near 78 mm/s. Neither backend hit the search limit in this run. The correction counts include repeated interactions. Small trajectory differences change later contacts. The carriers alone form an open system because mobile strand nodes also carry momentum. These numbers exercise [swept root reactions](../../docs/PHYSICS.md#swept-fiber-reactions) and do not establish material accuracy for a real brush.

The [Lean carrier check](../../verification/README.md#attachment-loads) uses the same coasting fixture. For a separate controlled reversal, use `pairedBrush()` with its animation intact, set `physics.strandNodeMassKg` to 0.000001 and enable CCD on the coarse layer. The fine layer reached 0.981 mN at tick 61, substep 2, while its tick average was 0.851 mN. The [load breakpoint](../../docs/PHYSICS.md#carrier-load-peaks) at 0.9 mN caught this reversal with a sampling stride of 100 ticks.

## Energy balance

Run `node --import tsx benchmarks/fibers/energy.ts`. This advances the 1 mg coasting fixture for 120 ticks and fails at a positive substep residual change of 1 nJ or greater. Each run starts at approximately 66.4576 µJ. The table shows final mechanical energy in µJ.

| Substeps | Native | Rapier |
| ---: | ---: | ---: |
| 1 | 47.1891 | 46.6438 |
| 2 | 46.1326 | 45.4193 |
| 4 | 41.6387 | 41.8269 |
| 8 | 40.6166 | 40.8243 |

Before resolving closing velocity for persistent contacts, the eight-substep runs gained about 53 nJ at tick 12, substep 2. Native contact cleanup added 92.94 nJ of potential energy while contact motion lost 20.30 nJ and attachment lost 19.39 nJ. After the change the largest positive rise across all runs was 2.72 × 10⁻²⁰ J or less. Damping and inelastic impacts dissipate energy. Step size still affects the result, and these runs establish neither convergence nor physical calibration.

### Bending and timestep sensitivity

After generating `../Pip fibers.json`, run these from studio.

```sh
node --import tsx benchmarks/fibers/dynamics.ts --verify
node --import tsx benchmarks/fibers/dynamics.ts --refine --render
```

The hash check preserves the original independent springs in all three fixtures. The second command prints one JSON line per scene and material. Omit `--render` for measurements alone. Rendering writes scene JSON and PNG pairs named `Brush bend 0Hz`, `Brush bend 12Hz`, `Pip bend 0Hz` and `Pip bend 12Hz` in the parent folder. The 0Hz label means the optional bending term is omitted. Both materials render with four substeps at tick 81 for Brush and tick 120 for Pip. Use `--cpu` for CPU rendering.

The table shows the largest difference in joint or tip position in mm between adjacent substep counts over every tick, at 120 Hz on the native backend. Brush has 1,152 strands and runs for 144 ticks. Pip has 48,400 strands in nine tail layers and runs for 120 ticks. Both scenes have self-contact disabled.

| Scene and bending | 1 vs 2 | 2 vs 4 | 4 vs 8 |
| --- | ---: | ---: | ---: |
| Brush, omitted | 5.43391 | 5.54207 | 5.57588 |
| Brush, 12 Hz | 0.57849 | 0.45741 | 0.29161 |
| Pip, omitted | 0.50039 | 0.32659 | 0.17456 |
| Pip, 12 Hz | 0.23709 | 0.15725 | 0.12470 |

Bending changes the material and the length solver. Brush shows a visible change in buckling during the reversal. The difference in the settled Pip render is subtle. These measurements quantify sensitivity to timestep. They provide no collision guarantee or physical calibration. Earlier Brush contact counts in this document used the independent springs.

The upright regression in [strands.test.ts](../../tests/strands.test.ts) checks a different question. For rest lengths a and b, lateral joint and tip displacements x and y, and gravitational acceleration g, the quadratic gravitational potential per unit node mass is −g (2x²/a + (y−x)²/b) / 2. Combining it with both restoring springs and the [bending term](../../verification/README.md#fiber-bending) gives a two-variable static equilibrium. With a 0.1 mm/s² sideways acceleration, the predicted displacements were 0.000045665 mm and 0.000051881 mm. The four-substep solution after two seconds was within 0.5% for both signs of the load.

### Physical bristle press

Run from studio. The physical example uses `dynamics.solidContacts` with a kinematic box, 1,800 bristles, 120 ticks per second, two substeps and 12 contact iterations. Its visual compression modifier is disabled.

```sh
node --import tsx examples/fiber-press.ts --physical --movie
node --import tsx benchmarks/fibers/press.ts
(
  export AGENTIC3D_HOME=$(mktemp -d)
  npm run -s open -- "../Physical bristle press.json" >/dev/null
  npm run -s x simulate '{"steps":240,"stride":240,"stop":{"kind":"strandSolid","entity":"brush","body":"shoe"}}'
)
```

The first command writes the editable JSON, PNG at one second, animated GLB and MP4 to the parent folder. Omit `--movie` to skip the video. Add `--rapier` to switch the body backend. Omitting `--physical` reproduces the separate visual compression study.

[The benchmark](press.ts) evaluates both backends. It uses the moving shoe center in the stationary fiber coordinate system and tests every deformed triangle against the axis-aligned box at every completed tick. Each face is inset by 0.000001 mm to allow touching. The independent triangle test caught a missing base radius even when the initial tapered proxy reported less than 0.000001 mm of penetration. Solid contact now uses the full base radius. The control detected 6,486 intersections between the lowered box and the undeformed mesh at tick 120 on each backend.

| Backend | First correction tick | Triangle tests | Intersections | Peak residual depth (mm) |
| --- | ---: | ---: | ---: | ---: |
| Native | 39 | 4,320,000 | 0 | 0.0000000652 |
| Rapier | 39 | 4,320,000 | 0 | 0.0000000652 |

These measurements cover this fixture for 240 tick ends. They exclude intermediate motion, contact between bristles and interpolation by external GLB players. The [solver guide](../../docs/MODELING.md#simulating-contact-with-solid-bodies) describes the physical assumptions and [Lean notes](../../verification/README.md#fiber-contact-with-a-solid) describe the algebra checked separately.

### Continuous solid contact

Run `node --import tsx benchmarks/fibers/press.ts --ccd` to enable the intermediate search on the same scene. Both runs first responded at tick 39. Each had 6,486 control intersections, zero intersections in 4,320,000 tick-end triangle tests and a maximum residual below 0.000000065 mm.

| Backend | Swept corrections | Unresolved searches |
| --- | ---: | ---: |
| Native | 210,801 | 0 |
| Rapier | 210,736 | 0 |

A correction can recur as the plate keeps pressing. The previous run left three native searches and five Rapier searches unresolved. Combining the support planes and tracking the earliest possible time resolved all eight with the same 256-sample subdivision budget. The widest reported first-hit bracket on either backend was 2⁻²⁵ tick. The CCD benchmark now fails on any unresolved search, missing swept response or first-hit bracket wider than that two-substep limit. The triangle checks cannot rule out penetration between frames. For isolated crossings run `node --import tsx --test tests/strand-solid.test.ts`. These tests also exercise a rotating box, a moving brush, reset, near misses and the discrete control.
