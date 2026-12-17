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
