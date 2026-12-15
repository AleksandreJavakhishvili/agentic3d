# Desk lamp · initial delivery and client revision

Two fresh artists received the same [catalog brief](brief.txt) and tool-specific launch instructions. The Agentic3D artist also received the standard inline Compose starter from commit 50015d7. A second fresh pair received copies of their respective projects and the same [change request](revision.txt). The second pair had no conversation history or inline starter. All four tasks used the same model and inherited reasoning setting. This measures a handoff between agents. Each pair ran concurrently on one machine. The two designs, lighting and sample budgets differ (192 Agentic3D samples, 40 Cycles samples).

| Stage | Agentic3D | Blender |
| --- | --- | --- |
| Initial | [![Original](agentic3d/result.png)](agentic3d/result.png) | [![Original](blender/result.png)](blender/result.png) |
| Revision | [![Revised](agentic3d-edit/result.png)](agentic3d-edit/result.png) | [![Revised](blender-edit/result.png)](blender-edit/result.png) |

Two fresh reviewers received the four unlabeled images in opposite pair orders. Both favored Blender for original realism, original brief fidelity and overall catalog readiness. They cited clearer reflections, floor lighting, articulated hardware and cord curvature. Revision fidelity split. Agentic3D preserved a darker oxblood finish, while Blender made the five dots more legible. Both preserved the original framing.

## Authoring measurements

| Stage | Tool | Seconds | Calls | Uncached input | Cached input | Output | Total | Weighted units |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | Agentic3D | 122.345 | 16 | 13,321 | 271,509 | 3,453 | 288,283 | 0.05774 |
| Initial | Blender | 93.754 | 5 | 8,684 | 73,138 | 3,353 | 85,175 | 0.03276 |
| Revision | Agentic3D | 47.787 | 7 | 8,181 | 104,589 | 1,293 | 114,063 | 0.02510 |
| Revision | Blender | 68.089 | 7 | 9,394 | 113,196 | 1,325 | 123,915 | 0.02734 |
| Combined | Agentic3D | 170.132 | 23 | 21,502 | 376,098 | 4,746 | 402,346 | 0.08284 |
| Combined | Blender | 161.843 | 12 | 18,078 | 186,334 | 4,678 | 209,090 | 0.06010 |

Combined times sum the two artist tasks per engine. Counts include repeat cached context and tool interactions. Coordination, launching reviewers, judging and engineering are excluded. Illustrative weights per million tokens are 1 uncached, 0.1 cached and 5 output. [Aggregate results](usage.json) include matched-cache and cold scenarios. Billing depends on actual rates.

The one-refinement instruction was unenforced. The first Agentic3D artist made multiple lighting trials and inspected the API to discover valid light power and exposure ranges. This trial includes those retries. Both artists also chose their own rendering settings. A single paired run cannot establish typical costs. The revised Compose starter now describes the units, and save accepts a fixed exposure for subsequent variants. These changes came after the trial. Repeat on unseen briefs before attributing any savings to them.

## Reproduce

Use a disposable checkout with native rendering available. Each script overwrites its own scene and PNG. Editable files are generated locally. Run from this directory and serve index.html over HTTP to switch between variants.

```sh
for dir in agentic3d agentic3d-edit; do (cd "$dir" && node --import tsx make.ts); done
for dir in blender blender-edit; do (cd "$dir" && blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python make.py); done
```

To aggregate an independent rerun with four private single-task logs, run `node usage.mjs A3D_FIRST BLENDER_FIRST A3D_EDIT BLENDER_EDIT 1 0.1 5`. Keep logs private. Regenerating the images alone cannot reproduce artist usage.

## Follow-up on automatic metering

The original floor occupied 878,225 of 1,048,576 pixels. The teal image averaged 142 on a 0–255 luma scale, while the lamp alone averaged 90. This follow-up uses the [automatic subject option](../../docs/LIGHTING.md#automatic-subject-metering). Both scenes retain the same camera, light powers, materials, 192 samples and filmic settings. Only the exposure changes.

| Variant | Original | Automatic subject | Exposure in stops | Lamp mean luma |
| --- | --- | --- | --- | --- |
| Teal | [Original](agentic3d/result.png) | [New](meter/agentic3d.png) | 0.5 → 2.125 | 90.18 → 144.10 |
| Oxblood | [Original](agentic3d-edit/result.png) | [New](meter/agentic3d-edit.png) | 0.5 → 2.1875 | 89.95 → 144.74 |

The meter excluded the floor in both variants. The [measurements](meter/metrics.json) show no clipped subject pixels under the foreground metric. The red finish also appears lighter. For a darker finish choose a lower target or lock exposure across variants. The study took place after judging and is excluded from the artist results. It measures brightness, with no new claims about audience preference or token savings.

After rebuilding the two Agentic3D scenes, run `node --import tsx benchmarks/lamp/meter.ts /tmp/lamp-meter` from the studio root on a Metal host. Open the two HTML files to compare each pair and reveal the order.
