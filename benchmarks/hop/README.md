# Beacon hop

[Animated GLB](hop.glb) · [Editable project](scene.json) · [Brief](brief.txt) · [Surprise revision](revision.txt)

| Vertical hop | Shifted hop with a turn |
|---|---|
| ![First apex](apex-3.png) | ![Revised apex](apex-4.png) |

These extra renders use 64 split samples with guided denoising at 480 × 360. The timed task used eight CPU samples at 320 × 240. Both views are sampled at half a second.

## Two deliveries per project

Four fresh medium-effort agents used the same original mascot, scene, CLI access and allowance of ten invocations and three minutes per turn. Each pair ran concurrently, the baseline pair first. Agents saw the second brief only after delivering the first. No human repaired the results. The prior build required a second command to export animation. The new build added both a track example and animated bundles. This test cannot isolate their individual effects.

| Session | CLI calls by turn | Failed calls | Total tokens | Agent seconds | Outcome |
|---|---:|---:|---:|---:|---|
| [Prior](baseline.json) 1 | 10 | 4 | 135,609 | 36.74 | Could not set animation target |
| Prior 2 | 10 + 7 | 2 | 244,849 | 69.08 | Passed with separate exports |
| [Bundled](bundled.json) 1 | 4 + 4 | 0 | 139,338 | 48.04 | Passed |
| Bundled 2 | 6 + 4 | 0 | 175,531 | 54.69 | Passed |

Across all attempts, total tokens including cached input divided by successful two-turn projects were 380,458 before and 157,434.5 after. Summed active seconds per success were 105.82 and 51.37. One failure strongly affects these figures. This small trial measures editing a rigid assembly, with no claim about billing, skeletal deformation or other engines.

The [checker](check.mjs) verifies an unchanged rest scene, clip timing, key times, one saved revision per turn, image review in each agent log, file checksums and deterministic regeneration. It loads each animated GLB through the Khronos validator and Three.js, checks every part's world matrix against the prescribed movement at 61 times including both endpoints, then checks undo on a copy. Maximum absolute matrix component error was below 0.000001. All successful agents produced identical animated model and PNG hashes per turn.

## Visual review

A separate reviewer saw the two timed images without build labels. They identified the rightward shift and turn, found no clipping and rated both 2/5 for grain and poor definition on the lower body. The model has a cylindrical base. The reviewer's impression of transparent limbs illustrates how unclear the base looks. Matching image hashes leave no basis for a preference between builds.

| Timed render | Split sampling | Split with guided denoising |
|---|---|---|
| ![Raw](raw.png) | ![Split](split.png) | ![Guided](guided.png) |
| 25.07 | 22.27 | 8.35 |

Numbers are root mean square error in 8-bit RGB against a 128-sample split reference at the revised apex. Each candidate uses eight samples. The last two images are separate experiments. Guided filtering still leaves spots on the platform and softens edges. This comparison uses a single scene and shared sampling sequences.

## Reproduction

Build native releases 0c24be9 and 039039f with web export. Run from studio with the updated executable at its standard path.

```sh
AGENTIC3D_BASELINE=/absolute/path/to/prior node benchmarks/hop/setup.mjs
node benchmarks/hop/setup.mjs
node benchmarks/hop/quality.mjs
```

Give each isolated home to a new agent with HOME replaced in the brief. After the first delivery, record the call count with `wc -l < "$home/calls" > "$home/first-count"` before sending the revision to the same agent. Keep failed attempts and their logs. For each pair, run `node --import tsx benchmarks/hop/check.mjs HOME1 LOG1 HOME2 LOG2`. An unsuccessful attempt produces a nonzero exit. The logs must include image tool outputs and per-turn usage counters.

## Full motion and material boundaries

[Watch the comparison](filters.mp4) with guided filtering on the left, diffuse in the middle and the unfiltered 512-sample reference on the right. The clip plays at normal speed and then at one-third speed. The measurements use the original PNGs, before video encoding.

| Guided | Diffuse |
|---|---|
| ![Guided at the apex](guided.png) | ![Diffuse at the apex](diffuse.png) |

Two blind reviewers independently preferred diffuse for eye shape and cleaner outlines. Both noted slightly softer texture. Each saw three still pairs (frames 4, 15 and 22), with opposite order and different seeds. They did not assess playback smoothness.

The [sequence test](sequence.mjs) renders all 31 poses from zero to one second inclusive at 30 Hz, 320 × 240, eight split samples, CPU. One fixed seed per run preserves sample correlation between frames. The reference uses 512 split samples and seed 7431. The two candidate runs use [seed 0](results-0.json) and [seed 19](results-19.json) with reversed filter order. Values below pool squared errors before taking the square root. Lower is better.

| 8-bit RGB RMSE | Guided | Diffuse | Reduction |
|---|---:|---:|---:|
| All pixels | 7.64 | 7.13 | 6.7% |
| Change in error between adjacent frames | 4.26 | 3.42 | 19.8% |
| High-contrast edges | 17.04 | 12.07 | 29.2% |
| Mint pixels around the eyes | 14.51 | 11.57 | 20.3% |

Frame change measures the difference between candidate and reference frame deltas at the same screen coordinates. It includes changing edge bias and reference noise. It cannot detect stationary noise. The edge mask includes pixels where any reference channel differs by more than 32 from the pixel above or to the left. The eye proxy uses reference green above 85 and more than 45 above red and 12 above blue. Both masks are computed independently of the candidate. Median CLI time per frame was 36.2 and 35.5 ms for guided, 35.8 and 36.2 ms for diffuse. These timings include process startup and project reads. No speed advantage is established.

Run from studio with a native release. Use a new output directory when changing the reference renderer. The test caches reference images by source and settings. Results and individual frames stay in the output directory.

```sh
node benchmarks/hop/sequence.mjs .local/hop-frames
SEED=19 node benchmarks/hop/sequence.mjs .local/hop-frames diffuse robust guided raw
node benchmarks/denoise/guided.mjs '' 8 --diffuse
```

The [five-scene check](../denoise/diffuse8.json) used three progressive seeds and an independent 384-sample random reference. At eight samples diffuse reduced mean squared RGB error and edge error on each scene. On the glass and metal Allegra ring the change was small (91.28 to 90.84 overall MSE). The other four scenes were Beacon Steps, the desk lamp, Porter and the carriage. These CPU results do not quantify GPU image quality.

## Metal under camera motion

[Watch the camera move](orbit.mp4). From left to right the panels show Metal guided, Metal diffuse and the independent CPU reference. The sequence repeats at one-third speed. The camera moves laterally while the mascot hops and turns between a glass sphere and a brass sphere.

On an Apple M5 Max, the [original hop](metal-0.json) and [repeat](metal-19.json) use the same poses and CPU references as above. The [moving camera](orbit-0.json) and [repeat](orbit-19.json) add glass, brass and a camera track. All scores pool squared errors across both seeds before taking the root.

| 8-bit RGB RMSE | Fixed guided | Fixed diffuse | Moving guided | Moving diffuse |
|---|---:|---:|---:|---:|
| Full image | 7.65 | 7.13 | 6.97 | 6.56 |
| Change in residual | 4.26 | 3.42 | 6.01 | 5.44 |
| Edges | 17.02 | 12.05 | 15.96 | 13.47 |
| Mint proxy | 14.50 | 11.54 | 13.94 | 11.26 |

On the moving view, edge error fell 15.6% and frame-to-frame residual error fell 9.4%. Both filters produced identical RGB hashes within the central 70% of each sphere's projected radius for each seed. The test computes these masks independently from the SDK camera and checks 46,791 pixels per sphere per seed. Reflections still show grain. The change in scene means differences between the two rows of experiments cannot be attributed solely to camera motion.

Build with `cargo build --release --locked --features web-export,metal` in native-agent. From studio run the following commands. Each uses 31 eight-sample Metal frames per filter and caches 512-sample CPU references.

```sh
for orbit in 0 1; do
  ORBIT=$orbit BACKEND=metal node benchmarks/hop/sequence.mjs .local/hop-frames guided diffuse
  ORBIT=$orbit BACKEND=metal SEED=19 node benchmarks/hop/sequence.mjs .local/hop-frames diffuse guided
done
```
