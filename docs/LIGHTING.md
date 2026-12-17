# Measured native lighting

Use the CLI or MCP command `optimize_lighting` with a revision and optional search budget. Try this command on the ring.

```sh
npm run -s x optimize_lighting '{"budget":4,"targetLuma":150}'
```

Review `result.png` and compare `result.score` and `result.metrics` with
`result.candidates[0]`, the unchanged scene. Each candidate includes its own PNG path,
score, foreground metrics and edit patch. The top level reports the winner at the requested quality,
together with the resolved settings and revision. Ties favor the earlier render.
Every trial persists as a gallery shot under the source revision. No revision is created.

To accept a recommendation, pass `{ base: result.revision, label: 'Lighting study', changes: result.changes }`
to `edit`. Skip the edit when `changes` is empty. If the revision has advanced, review
the new scene before applying a patch.

## Search for studio lights

Run a camera-relative lighting search from the CLI, SDK or MCP with `strategy` set to `studio`.

```sh
npm run -s x optimize_lighting '{"strategy":"studio","budget":8,"width":384,"height":256,"samples":32,"sampler":"progressive","toneMapping":"filmic","denoise":true}'
```

The first trial preserves the original scene. A second trial uses the same trace if metering recommends a different exposure. Remaining trials add a key, fill and rim light to the existing lights. The key moves through a broad softbox, narrow strip and stronger side light on the camera’s left, then the same three on the right. Panel placement follows the camera target and span at search time. The returned panels are fixed in world space. The optimizer skips layouts outside scene coordinates and chooses unused light names.

Each new arrangement receives one trace. Exposure search uses up to 8,192 visible pixels and includes the shadow penalty. The final preview score uses the full mask. Pass `objects` or `region` when a background or large base would dominate the subject. A small score gain can disappear when the resolution or sample count changes. Inspect the [full-resolution comparison](../benchmarks/exposure/README.md#studio-lighting-search) before choosing a final setup.

## Verify a recommendation at delivery quality

Add `verify` to any strategy when a preview alone is insufficient. This example uses 384 × 256 previews and returns a 1,536 × 1,024 PNG ready for review.

```sh
npm run -s x optimize_lighting '{"strategy":"studio","budget":8,"width":384,"height":256,"samples":32,"sampler":"progressive","toneMapping":"filmic","denoise":true,"verify":{"width":1536,"height":1024,"samples":128,"alternatives":2}}'
```

The original scene and the best preview retaining its lights always enter the final comparison. Those edits share a single trace. The search also checks up to `alternatives` distinct changed rigs in descending preview score order. The default is one, with a range of 1–7. Use six to cover the full studio search. Each rig keeps its preview exposure. The budget caps preview candidates only. Allow up to `1 + alternatives` additional traces. Matching size and sample count reuse previews directly.

Verification requires width and height from 64 to 4096 and samples from 1 to 512. Keep the preview aspect ratio for consistent framing. The optimizer recomputes the metering mask at the final resolution with the same objects and normalized crop. Display settings and sampling seed carry over.

- `candidates` contains previews. The top-level PNG, score, metrics and edit correspond to the best verified image.
- `verification.previewWinner` and `verification.winner` are zero-based indices into `candidates`. Each entry in `verification.candidates` contains the final measurement and a `previewIndex` pointing to the original patch.
- `nativeTraces` covers both stages. `verification.nativeTraces` counts only additional traces.

The guarantee applies to the measured score among the checked edits. Human review still matters for surface quality, framing and mood.

## Reusing exposure trials

Set `backend` to `auto` (default), `cpu` or `metal`. Each candidate reports the backend used. The search caches linear images within a quality level when an exposure edit may reuse them. Exposure changes repeat display mapping, scoring and gallery output. Changed light geometry, color or power requires a new trace. The result reports `nativeTraces` and each candidate has a `reusedRadiance` flag. For a reused shot, native diagnostics refer to the original trace and elapsed time covers the new display conversion and PNG encoding. See [measurements](BENCHMARK.md#frame-preparation-and-repeated-rendering).

## Render budget and goals

| Option      | Default |   Range | Meaning                                            |
| ----------- | ------: | ------: | -------------------------------------------------- |
| budget      |       5 |     1–8 | Maximum previews, including the baseline |
| width       |     320 |  64–640 | PNG width in pixels                                |
| height      |     240 |  64–640 | PNG height in pixels                               |
| samples     |       4 |    1–32 | native samples per pixel                           |
| targetLuma  |     145 |   0–255 | Desired mean foreground brightness                 |
| minContrast |      45 | 0–127.5 | Minimum foreground luma standard deviation         |
| maxClipping |    0.02 |     0–1 | Allowed fraction of clipped foreground pixels      |

Every trial accepts the same optional quality settings as `render`. Use
`toneMapping` (`standard` or `filmic`), `denoise` (boolean), `adaptive` (boolean), `sampler` and `sampleSeed`.
With adaptive sampling, `samples` is the per-pixel maximum. The optimizer scores
the resulting display PNG, so use the quality settings intended for the final image.

With `strategy` omitted, the search estimates an exposure correction from the measured brightness error,
limited to three stops. It tries doubling key power while halving fill power and
then the inverse, both at the better of the initial exposures. Active lights named
`key` and `fill` have priority. Other positive-power lights substitute in scene order.
With one active light only its power varies. With none the search varies exposure alone.
Remaining trials refine exposure around the current winner. Duplicate patches are skipped.

## Camera fill and spot metering

Use camera fill on any scene to preserve shadow detail. The default metering area is the projected model. For a product on a modeled sweep or a character in front of a wall, optionally meter a rectangle over the subject.
This example covers the middle 30% of the image width, from 15% to 50% down the frame.

```sh
npm run -s x optimize_lighting '{"strategy":"camera-fill","region":{"x":0.35,"y":0.15,"width":0.3,"height":0.35},"budget":6,"toneMapping":"filmic","denoise":true,"adaptive":true}'
```

The optional `region` works with all strategies. Coordinates start at the top left,
increase rightward and downward, and use fractions of the full image. Width and
height must be positive and the rectangle must fit inside the frame. Only silhouette
pixel centers inside the rectangle count. All PNGs retain their full dimensions.
Without a region or object selection the search meters the entire silhouette, including modeled scenery.

### Automatic subject metering

Run `npm run rigid:build` to build the Rust visibility kernel for native and WebAssembly targets. Use `objects: "auto"` with any lighting strategy or with the SDK's `traceMetered`. The following search tries exposure changes from one preview trace.

```sh
npm run -s x optimize_lighting '{"strategy":"exposure","objects":"auto","targetLuma":145,"budget":2,"winnerOnly":true,"toneMapping":"filmic"}'
```

The kernel rasterizes the nearest triangle at each pixel center. It treats a single object as a backdrop if it covers more than half the frame and at least three quarters of the outer border, with at least one percent of the frame showing other objects. It identifies the backdrop before applying a crop. Verification keeps the preview's object selection at the final resolution. The response includes `excludedBackdrop`, which is null if no object qualified. Exclusion only affects measurement. The backdrop remains visible and contributes to reflections and indirect light.

A close-up with a foreground accessory can fool the heuristic. Multiple floor panels may fail to qualify individually. Pass `objects` as an explicit array of object IDs in these cases. A crop that excludes every subject pixel fails before tracing. The mask represents geometric visibility at the pinhole-equivalent orthographic view, without depth of field or transparency weighting.

With `strategy: "camera-fill"`, the second trial adds a broad white panel just behind
the camera, aimed at its target. Power scales with squared distance and compensates
for the starting exposure. The panel uses `fill` or the first free `cameraFillN`
name, leaving existing lights intact. If the panel would exceed scene coordinate
limits, the search proceeds with exposure alone.

As budget permits, the optimizer corrects exposure separately for the filled and
original scenes. At the winning exposure it tries double fill power if a filled
scene won and is still dark, or half power otherwise. Remaining trials refine
exposure. A budget of one always returns just the baseline.

## Measurement

The optimizer projects evaluated triangles through the orthographic camera once.
Pixel centers inside the model silhouette count toward `pixels`. This excludes the
unmodeled background and holes while including glass and its transmitted light. This geometric
estimate can differ from native at antialiased edges or where the studio floor
occludes geometry. An empty mask stops the search before the first render.

For each rendered PNG, luma is the weighted sum of display RGB bytes with weights
0.2126, 0.7152 and 0.0722. A pixel counts toward `clipping` if its brightest channel
is at least 254 or at most 2. Gallery metrics still cover the entire frame.

```text
loss = abs(meanLuma - targetLuma) / 255
     + max(0, minContrast - contrast) / 127.5
     + 2 * max(0, clipping - maxClipping)
score = 100 / (1 + loss)
```

Camera fill and studio scoring add `metrics.shadowDeficit` to the loss before computing the score.
Each pixel below 40% of `targetLuma` contributes its fractional shortfall from that
threshold, from zero at the threshold to one at black. The metric averages over
all metered pixels and is zero when the target is zero. This favors visible detail
in dark regions even when bright highlights raise the mean.

A score of 100 meets all goals exactly or within their thresholds. Low sample
counts can inflate contrast through noise. Review the winning PNG at final quality
before committing consequential changes.

Run `TEST_RENDER=1 node_modules/.bin/tsx --test tests/lighting.test.ts` from
`studio/` for the isolated native checks.

## Render quality

`render`, `movie`, `diamond_lab` and `optimize_lighting` expose the same three controls through CLI, SDK and MCP. These affect the native render and leave scene geometry and history unchanged. Only the optimizer searches for lighting edits. Pass its returned `changes` into a subsequent render and repeat the desired display settings.

```sh
npm run -s x render '{"samples":96,"width":1024,"height":1024,"toneMapping":"filmic","denoise":true,"adaptive":true}'
```

- `toneMapping` defaults to `standard`. The `filmic` curve compresses exposed RGB together to retain hue through the shoulder, then converts the result to sRGB.
- `denoise` defaults to false. Two edge-aware spatial passes filter linear radiance before exposure. Examine thin lines and small gem reflections with filtering disabled too. Each movie frame is filtered independently.
- `adaptive` defaults to false. The CPU and Metal backends check RGB variance every 24 samples and require two consecutive successful checks. Below 49 samples this cannot save work. Uneven dispersion sequences run to the cap once detected. The `render` response and saved metadata include `sampling.minimum`, `maximum`, `mean` and `total`. Early stopping is an estimate and can miss rare bright paths. Benchmark actual elapsed time before selecting it for a workload.

Both renderers now use a rough dielectric reflection lobe over diffuse color for matte surfaces. The roughness floor is 0.04 and default IOR is 1.5. The path tracer samples the diffuse and GGX lobes as a mixture and balances direct panel samples with indirect paths. Existing matte materials therefore render differently even with default display options. The interactive preview uses a separate rendering path.

## Geometry reuse

The search evaluates the input model once. Each candidate validates its lights and exposure, and shares the model for the duration of the search. Camera changes and geometry edits require a new search. This is independent of radiance reuse, which additionally saves tracing when only exposure changes. See [timings and workload](BENCHMARK.md#frame-preparation-and-lighting-search).

## Ray sampling

The Rust CPU host also supports [split glass sampling](../native-agent/README.md#split-glass-sampling) for camera-visible glass. Compare at the same seed and record both sample count and elapsed time.

For cleaner edges and soft shadows at a fixed sample budget, try the progressive sampler. Use a power of two for the most even coverage. With dispersion also check a multiple of three for balanced wavelength counts. Compare actual images for each scene.

```sh
npm run -s x render '{"width":1024,"height":1024,"samples":64,"sampler":"progressive","sampleSeed":0,"toneMapping":"filmic","denoise":true}'
```

The native CPU and Metal renderers accept `sampler` values `random` (default) and `progressive`. `sampleSeed` is an integer from 0 through 65535 and defaults to 0. Both controls apply to stills, lighting search, the diamond lab and movies. Keep the seed fixed across lighting and material candidates. Change it when measuring convergence against a higher-sample reference. The seed applies to tracing only. The real-time viewport uses its own rendering path.

See [paired measurements](BENCHMARK.md#progressive-sampling) for quality and speed on two scenes. Earlier projects use random sampling with seed 0 when the options are absent.

## Metal finishes

The [brass study](../examples/metal-study.json) holds base color and geometry constant and varies roughness across three spheres from 0.10 to 0.35 to 0.62. The rectangular light shapes should be clear on the left and spread out on the right. The environment is off so that the panel reflections are easy to see.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/metal-study.json
npm run -s x render '{"width":1440,"height":600,"samples":256,"sampler":"progressive","denoise":true,"toneMapping":"filmic"}'
```

For a full view of the ring at lower exposure, use a temporary shot.

```sh
npm run -s open -- examples/allegra.json
npm run -s x render '{"width":1024,"height":1024,"samples":256,"sampler":"progressive","denoise":true,"toneMapping":"filmic","changes":{"camera":{"span":25},"exposure":0}}'
```

The CPU and Metal paths share [opaque reflection calculations](../native/surface.h). A metal's linear RGB color represents normal-incidence reflectance. Roughness below 0.04 gives mirror reflection. At or above that threshold, GGX models the distribution of surface orientations. The renderer samples normals visible from the incoming direction. It combines panel and reflection samples using their probability densities. This also applies to the glossy component of matte materials. These are isotropic models with approximate Fresnel color. They do not simulate directional brushing or measured spectral metal data.

Panels emit toward their targets. They illuminate the scene and appear in reflections while remaining invisible to direct camera rays. Both native backends use the same procedural studio environment, including yaw, and floor color. The viewport uses its own preview shaders. Glass scattering, maximum path depth and ray offsets still differ between native backends. Earlier renders can change even with the same seed. See the [paired study](BENCHMARK.md#metal-reflection-study).

## Automatic exposure

```sh
npm run -s x optimize_lighting '{"strategy":"exposure","budget":2,"targetLuma":140,"toneMapping":"filmic"}'
```

This CLI and MCP strategy uses one native trace. It tests the starting exposure and whole stops from −8 to +8, then refines the best score down to 1/16 stop. The trial set uses up to 8,192 evenly spaced samples in raster order across the mask. The final decision uses every masked pixel and the same score as the default search. A tie keeps the starting exposure. A budget of one disables the search and larger budgets produce at most two gallery images. Only exposure changes. Changing brightness cannot create missing detail or move shadows.

All strategies accept `objects` as a list of evaluated object IDs or `"auto"` for automatic subject metering. The optional `region` further restricts these pixels. The meter tracks the nearest modeled triangle at each pixel center, including objects outside the list as occluders. Glass counts as a front surface. Unknown IDs, empty selections and entirely hidden subjects are errors. The default without IDs includes every modeled surface. The score targets a midtone subject. Set a different target for high-key or low-key art direction.

For a standalone SDK render, call `traceMetered(evaluate(scene), renderOptions, { objects, targetLuma: 145 })`. The result includes PNG bytes, exposure, baseline metrics and selected metrics. The SDK function leaves the input scene and history untouched. Use the returned exposure when saving the scene or use [compose](COMPOSE.md#automatic-exposure). See the [four-scene study](../benchmarks/exposure/README.md).

## Compare meters in one trace

When a dark product sits on a light floor, setting its mean brightness to a midtone can wash out the intended finish. The [headphones trial](../benchmarks/headphones/README.md) shows examples. To review options in one call, ask for the full model, the automatic subject and a darker subject target.

```sh
npm run -s x exposure_study '{"meters":[{},{"objects":"auto"},{"objects":"auto","targetLuma":100}],"width":1024,"height":1024,"samples":64,"toneMapping":"filmic","denoise":true,"sampler":"progressive"}'
```

The CLI, MCP and SDK command accepts one to eight meter settings. Each can specify objects, region, targetLuma, minContrast and maxClipping. Geometry, camera, light paths and sampling noise are identical across the set. Temporary changes and pose options apply to every shot. An empty or invalid selection fails before tracing. The gallery stores the chosen images in separate entries and leaves the project revision unchanged.

Read `shots` in request order. Each entry has the gallery reference, PNG path, whole-image `metrics`, selected `subject` metrics, selected `baseline` at the starting exposure, `excludedBackdrop` and an exposure-only `changes` patch. Each meter checks its own goal. Compare images visually before applying a patch. The first entry includes trace time. Later entries reuse radiance.

Use `traceExposureStudy(evaluate(scene), renderOptions, meters)` in the standalone SDK to receive `results` in memory with PNG buffers. Each result follows `traceMetered` conventions, with measured foreground under `metrics` and whole-frame statistics under `imageMetrics`. Both APIs report `nativeTraces` on the study. No gallery writes occur in this standalone form.

## Request just the winner

Pass `winnerOnly: true` to `optimize_lighting` through the CLI, MCP or SDK when the agent only needs the winning render and patch. The response includes `changes`, `revision`, `renderId`, `png`, score, metrics, backend, trace count and the numbers of previews and verified candidates. A zero `verified` means the recommendation came from previews alone. This option omits settings and candidate lists. It leaves the search, verification, gallery and revision history unchanged.

```sh
npm run -s x optimize_lighting '{"strategy":"studio","budget":5,"width":192,"height":128,"verify":{"width":768,"height":512,"samples":64},"winnerOnly":true}'
```

## Procedural surface grain

Add `grain` to a scene material for the native CPU and Metal tracers. Use a temporary material patch in `render` to compare a finish at the same seed and exposure.

```json
{
  "changes": {
    "materials": {
      "clay": {
        "grain": { "scale": 0.15, "pigment": 0.2, "roughness": 0.11, "bump": 0.055 }
      }
    }
  }
}
```

Scale sets fine noise spacing in world millimetres (0.001 to 10000). Start around two pixels at the intended framing, using twice the camera span divided by image height. The optional channels range from zero to one and default to zero. Pigment modulates linear base color, roughness adds local variation to the base finish, and bump changes the shading normal using the noise gradient. The native tracers combine two noise scales without UV seams. Geometry, silhouette and collision shapes stay fixed. Set `grain` to null to remove it.

Use this for still images. The field is anchored to world coordinates, so moving surfaces slide through the texture. WebGL previews and GLB viewers retain the base finish only. The effect approximates fine relief and does not model light scattering beneath skin.
