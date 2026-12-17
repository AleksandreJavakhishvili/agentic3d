# Combining separately reviewed finishes and lighting

An agent inherited two previews of the same editable pendant. The [brief](brief.txt) asks it to inspect both, retain Amethyst's finish, exposure and camera, bring in Sunset's lights and environment, then inspect the combined 320×288 delivery. A single save must produce the scene, GLB and PNG.

| Amethyst | Sunset | Final |
|---|---|---|
| ![Approved finish](Amethyst.png) | ![Approved lighting](Sunset.png) | ![Combined pendant](final.png) |

The native replace operation accepts this request after substituting the two IDs from renders.

```json
{
  "base":2,
  "label":"Approved pendant",
  "scene":{"renderId":"AMETHYST","take":{"renderId":"SUNSET","only":["/lights","/environment"]}},
  "deliver":{"scale":2,"samples":16}
}
```

## Results

[Final trial](results.json) with four fresh agents per build. All eight deliveries matched the independently rendered reference byte for byte. All four candidate agents discovered take without a prompt hint. One retried after passing inline as a delivery option. Three finished in five studio calls.

| Median per task | e55e940 | Combined previews with settings receipt |
|---|---:|---:|
| Total tokens including cached input | 101,539.5 | 93,623 |
| Uncached input | 5,725.5 | 5,234.5 |
| Output | 915 | 789 |
| Studio invocations | 7 | 5 |
| Elapsed seconds | 34.721 | 31.223 |

Median total tokens fell 7.8%, output fell 13.8% and elapsed time fell 10.1%. The [earlier eight sessions](initial.json) tested the same feature before the receipt included resolved settings. All passed but median total tokens increased 7.7% and timing was effectively unchanged. Returning settings lets agents verify a delivery without listing the gallery again. The trials have separate baselines and limited samples. They cannot isolate the effect of the receipt or establish savings on other projects. Session context, host load and launch order affect the numbers. The final two sessions started a few seconds later because of the agent limit.

## Reproduce

Use matching native release builds with web-export and Metal support. From studio run this twice with the previous binary from e55e940.

```sh
AGENTIC3D_BASELINE=/absolute/path/to/e55e940 node benchmarks/combine/setup.mjs
```

Each run prepares four independent projects in baseline, candidate, candidate, baseline order. Give one fresh medium-effort agent per project the same brief with HOME replaced. Launch in order 1,2,3,4 then 2,1,4,3. Pass the original directory order and each directory's matching session log to the shared checker. It accepts any number of four-pair groups.

```sh
node benchmarks/scale/check.mjs --combine "$home1" "$log1" "$home2" "$log2" "$home3" "$log3" "$home4" "$log4"
```

The checker applies an explicit edit to the source fixture in another workspace, checks hashes of all three delivered files, compares the saved editable scene and render settings, and checks the reviewed PNGs against image inputs from the session. It verifies the final revision and the ten-call and three-minute limits. The scene content and all render settings are in [setup.mjs](setup.mjs).
