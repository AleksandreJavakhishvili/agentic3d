# Do smaller catalogs save agent tokens?

On one character revision, the scoped CLI catalog used fewer total tokens in all four pairs. All eight agents delivered the same editable change, GLB and PNG. The second pair was slower with scoped help. The agents shared a machine and ran concurrently within each round.

| Round and order | Full tokens | Scoped tokens | Full seconds | Scoped seconds |
|---|---:|---:|---:|---:|
| Original, full first | 125,123 | 88,795 | 27.905 | 23.982 |
| Original, scoped first | 108,764 | 101,478 | 25.237 | 27.806 |
| Finish fields, full first | 108,724 | 101,493 | 26.320 | 26.314 |
| Finish fields, scoped first | 92,380 | 74,854 | 27.618 | 20.790 |
| Sum | 434,991 | 366,620 | 107.080 | 98.892 |

Total tokens fell 15.7%, including cached input. Uncached input totaled 28,300 versus 16,365 and output totaled 2,176 versus 1,923. The counters reported zero separate reasoning tokens. Cache reuse, tool batching and retries vary. These figures include agent instructions, exclude orchestration and verification, and do not establish billed cost. The catalog was chosen in advance and each agent was required to read it. Clients with deferred discovery can behave differently.

In the [original round](baseline.json) on a0420be one full-catalog agent saw a material summary and attempted to create a matte material without roughness. Validation rejected the edit. The agent inspected the original and retried successfully. The first wrapper count includes one additional coordinator inspection of revision 2, so the agent itself made eight invocations. It received no help. The second [round](finish.json) exposed roughness, IOR, dispersion and grain when present. All four succeeded on their first edit. This sample is too small to attribute the difference in retries to that change.

## Compact discovery with all tools available

Eight more fresh agents ran the same hood revision with access to every tool. The compact arm saw shorter CLI help and could request individual argument definitions. Each round launched four independent sessions concurrently in full, compact, compact, full order. Both rounds used the same model and medium effort. All eight passed complete scene comparison, GLB and PNG checks, regeneration and undo. Each row sums two sessions per mode, including retries.

| Round | Full total tokens | Compact total tokens | Full seconds | Compact seconds | Failed commands, full / compact |
|---|---:|---:|---:|---:|---:|
| [Initial](compact-initial.json) | 226,233 | 179,158 | 51.032 | 48.190 | 0 / 1 |
| [Pointer example](compact.json) | 191,165 | 176,741 | 44.797 | 48.309 | 0 / 0 |

One agent in the initial compact arm retried an edit after a rejected JSON Pointer. The second build added a pointer example to compact listings and a more specific validation error. In the second round compact help used 7.5% fewer total tokens including cached input, with 6,443 versus 14,272 uncached input tokens and 1,036 versus 1,007 output tokens. Both compact agents performed three inspections apiece while both full agents performed two. Elapsed time rose 7.8%. With two agents per mode on the final build we cannot establish a reliable speedup or a change in retry rate.

Run `node benchmarks/catalog/setup.mjs compact` and pass `--compact` before the eight paths to the checker below. Use the same brief. The [scripted MCP comparison](../cost/README.md#tool-listing-plus-revision) measures serialized exchanges separately from agent usage.

## Repeat the experiment

Build the release binary with GPU features as in the [cost study](../cost/README.md). From the studio root run `node benchmarks/catalog/setup.mjs` on a POSIX system. It prints four temporary homes in full, scoped, scoped, full order. Assign one fresh session to each with the same model and medium effort. Replace HOME in the following brief with its directory.

> Work only in HOME. Use only shell calls to ./studio in that directory, no other commands, files, agents or repo inspection. This is a fresh client task. First run ./studio help unfiltered with max_output_tokens 9000 and read the tool catalog. Then use ./studio TOOL 'JSON' as needed. In the existing project change ONLY the hood's color to #758bff. Give the hood a new material named iris matching its current finish. Leave every other part and existing material unchanged. Save one editable revision, export that revision as GLB, and render it once at 320x240, 4 samples, default other settings. Keep the new revision current. No image review required. Within 3 minutes and at most 10 studio invocations, report revision and output paths briefly.

The wrapper limits CLI help and calls in the scoped arm to inspect, edit, export_glb, render and restore. It assumes cooperating agents and provides no OS isolation. Keep private logs outside Git. Run the check with each home immediately followed by its corresponding complete single-turn session log.

```sh
node benchmarks/catalog/check.mjs "$a" "$logA" "$b" "$logB" "$c" "$logC" "$d" "$logD"
```

The check compares the entire saved scene, validates glTF, checks hood and gem materials, decodes the PNG, then regenerates both files and tests undo in a copy. Calls count agent tool calls, which can bundle multiple studio invocations. Errors count failed studio invocations. Retain failed trials even if a log is incomplete and usage cannot be computed. The image is noisy at four samples. This study tests deterministic delivery of a requested revision. Initial creation, surprise revisions, visual preference and competitor comparisons remain separate tests.

## Copy a shared material in one edit

Eight fresh agents revised two projects with compact CLI discovery and the same brief in each pair. Each row sums two independent sessions per build. The [baseline](https://github.com/AleksandreJavakhishvili/agentic3d/tree/0e9ef6b/native-agent) used ordinary material and part patches. The new build adds [copyAs and combined inspect](../../native-agent/README.md#change-one-part-without-changing-a-shared-finish). All four agents on the new build chose copyAs. Three combined find with select.

| Fixture | Baseline tokens | Updated tokens | Baseline seconds | Updated seconds |
|---|---:|---:|---:|---:|
| [Lamp stem, metal](copy-metal.json) | 150,732 | 137,674 | 41.203 | 40.623 |
| [Pendant stone, glass](copy-glass.json) | 151,319 | 138,025 | 43.733 | 42.163 |
| Total | 302,051 | 275,699 | 84.936 | 82.786 |

Every baseline session needed two inspections and six CLI invocations. Each updated session needed one inspection and five invocations. All eight delivered the requested scene without retries, with matching GLB and PNG bytes within each fixture. The checker reopens the saved project and tests regeneration and undo. It verifies the glass IOR and transmission in the GLB and checks dispersion in the editable scene.

Total tokens including cached input fell 8.7%. Uncached input went from 16,409 to 15,846 and output from 1,909 to 1,809. Aggregate agent elapsed time fell 2.5%. One updated session on each fixture used fewer total tokens, while the other was close to baseline. The first updated lamp run was slower than its paired baseline. This small concurrent sample cannot establish a reliable time or billing advantage. Fixture setup, compilation, coordination and verification are excluded.

Both builds lack native extrusion import. For the pendant the setup evaluates four extrusions once with the full host and supplies the same indexed assets to both builds. The brilliant cut stays procedural. The initial checker flagged signed zero and an implicit pavilion angle. It now compares the JSON-serialized input with the default angle made explicit against the actual imported revision before checking edits. No agent reruns were needed.

To reproduce, build both release binaries with GPU features in separate worktrees. Point `AGENTIC3D_BASELINE` at the absolute path of the 0e9ef6b binary. Run `node benchmarks/catalog/setup.mjs finish` for metal or `node benchmarks/catalog/setup.mjs glass` for glass. Each prints four homes in baseline, updated, updated, baseline order. Launch one fresh agent per home concurrently with the earlier brief, substituting the values below. Keep the same model and effort across all sessions.

| Mode | Replace hood with | Replace iris with | Replace #758bff with |
|---|---|---|---|
| finish | stem | lagoon | #127c83 |
| glass | star0 | blush | #ffc7df |

Pass `--finish` or `--glass` to the checker before the eight paths. The wrapper logs only command names and exit codes. Keep session logs private.

## Indexed CLI discovery

Four fresh agents per round received the same hood brief above. Each round used compact, indexed, indexed, compact order with concurrent sessions. The checks compare the complete edited scene, regenerate GLB and PNG, verify the files, and undo on a copy. All eight deliveries passed, including those with failed commands.

| Round | Compact total tokens | Indexed total tokens | Compact seconds | Indexed seconds | Failed commands, compact / indexed |
|---|---:|---:|---:|---:|---:|
| [MCP help exposed on CLI](index-initial.json) | 125,275 | 210,434 | 40.623 | 60.471 | 0 / 4 |
| [Direct CLI signatures](index.json) | 125,145 | 124,270 | 41.152 | 41.335 | 0 / 0 |

The first index advertised MCP invoke in CLI help. Both indexed agents attempted an unavailable command. The CLI now lists direct commands and the compiler's stdin syntax. Each final session used five successful calls, including one inspection.

Across the final two sessions per mode, uncached input fell from 9,705 to 6,730 tokens (30.7%). Output grew from 837 to 889. Total model tokens including cached input fell 0.7%, with one pair improving and one regressing. Summed elapsed time rose 0.4%. No consistent speed or billing advantage is established. These are single-edit CLI results. The [MCP experiment](../cost/README.md#tool-listing-plus-revision) counts serialized exchanges separately.

To reproduce the second round, use the same release GPU build, model and effort across four homes from `node benchmarks/catalog/setup.mjs index`. Use the brief above, then run `node benchmarks/catalog/check.mjs --index` followed by the four home and log pairs. The first round records a development build before the CLI fix.

## Save and deliver

The same hood brief makes no mention of the [delivery option](../../native-agent/README.md#save-and-deliver-in-one-call). Four fresh agents per round used indexed CLI help and the same model and effort. Each row sums two sessions per build. Agents ran concurrently in prior, updated, updated, prior launch order. Both rounds include all attempts.

| Round | Prior tokens | Updated tokens | Prior seconds | Updated seconds | Prior calls | Updated calls |
|---|---:|---:|---:|---:|---:|---:|
| [Manifest path only](delivery-initial.json) | 135,806 | 227,590 | 46.108 | 61.000 | 11 | 17 |
| [Named files in help and receipt](delivery.json) | 147,115 | 112,655 | 47.062 | 39.513 | 11 | 8 |

Both initial agents used deliver, looked up their outputs and exported the GLB again. Both extra GLBs matched the original. The final receipt lists the exact files beside the manifest. Each updated agent called help, inspected twice, and delivered with one edit. Neither issued a separate export or render. All eight scenes, PNGs and GLBs passed the same regeneration and undo checks. The checker also verifies the delivery hashes and editable files.

In the final round both pairs improved on elapsed time and total model tokens. Aggregate total tokens including cached input fell 23.4% and elapsed time fell 16.0%. Uncached input only fell from 6,712 to 6,541 tokens. Output fell from 917 to 846 tokens. These two pairs do not establish a general speed advantage or billed cost reduction. Compilation, fixture preparation, orchestration and verification are excluded.

To repeat the final round, build the release GPU binary from 3563d82 separately, point AGENTIC3D_BASELINE at that executable and build the updated binary. Run `node benchmarks/catalog/setup.mjs delivery`, launch the four agents with the brief above, then pass `--delivery` and the four home and log pairs to `node benchmarks/catalog/check.mjs`. The first row records the development version before the receipt change.

## Import a lamp from disk

Eight fresh agents imported a 196,536-byte lamp and recolored a shared material. Both groups could use shell tools to stream the request without passing geometry through the model. One group could also use the Rust project library. Every delivery preserved all other scene fields, regenerated exactly and passed undo. The GLB and PNG hashes matched across both rounds. The four-sample image is visibly noisy.

| Round | Library enabled | Total tokens | Uncached input | Output | Seconds | Failed CLI calls |
|---|---|---:|---:|---:|---:|---:|
| [Original](library-initial.json) | No | 131,012 | 8,168 | 1,010 | 44.391 | 3 |
| Original | Yes | 118,981 | 8,157 | 977 | 41.534 | 2 |
| [Updated](library.json) | No | 94,161 | 7,853 | 867 | 38.594 | 0 |
| Updated | Yes | 94,334 | 7,968 | 790 | 35.754 | 0 |

Each row sums two concurrent sessions. All four original agents piped JSON without the required dash, received a missing base error and retried. Neither library agent used the library. The updated CLI accepts implicit pipes for commands with required arguments, explains explicit stdin syntax and shows a library example when enabled. Both updated library agents used digest-pinned imports. All four updated agents succeeded on the first attempt.

Across rounds, total model tokens fell 24.6%, uncached input fell 3.1% and summed elapsed time fell 13.5%. The changes were tested together. Within the updated round the library pair used 8.9% fewer output tokens and 0.2% more total tokens. One library agent was slower than its paired shell agent. The [large inline MCP savings](../cost/README.md#saved-project-import) do not carry over to agents that already stream files. This small test establishes no billing advantage.

### Reproduce the import trial

Build the Rust binary with `cargo build --manifest-path native-agent/Cargo.toml --locked --release --features gpu`. Run `node benchmarks/catalog/setup.mjs library`. It creates four temporary workspaces in shell, library, library, shell order. All receive the same minified lamp file, compact CLI help and permission to pipe JSON. The two library wrappers also set the library root. The first round used the executable from a7a501a. The second adds pipe handling and CLI guidance. Both use the same five scoped commands.

Start four independent fresh sessions with the same model and effort. Substitute only the directory in this brief.

> Work only in HOME_DIR. First run ./studio help there. Import Lamp.json into the fresh workspace (base 1) with the existing material used by part5 recolored to #496588 everywhere it is used. Preserve all other scene fields. Deliver one committed revision 2 with its editable scene, GLB and 320x240 PNG at 4 samples. Use only ./studio for project operations. You may use shell, jq or Python to read Lamp.json and pipe JSON, without changing the source. No wrapper inspection, repository access, direct DB access or other agents. Limit 10 studio calls and 180 seconds. Report revision and file paths briefly.

Run `node benchmarks/catalog/check.mjs --library` with four alternating home and session-log pairs in setup order. Keep session logs private. The checker collects one complete task per log, checks the untouched source and exact saved scene, reads the GLB, verifies the delivery file hashes and PNG settings, regenerates the GLB and PNG in an isolated workspace, and restores the original revision. The library-use field detects literal references in agent commands, so verify indirect invocations separately. Totals include cached input and all retries. They exclude the coordinator, fixture preparation, compilation and independent verification. Runtime sums individual agent durations, which overlap. Cache reuse and shared machine load can affect results.

## Isolating a shared procedural shape

The [brief](shape.txt) asks for a private copy of one of twelve pendant settings. The agent must preserve the contours, change the bevel from 0.43 to 0.18 and deliver editable geometry and a preview. Each round used four fresh concurrent sessions with the same model and effort. The previous build ran first and last.

| Round | Build | Passed | Total tokens per attempt | Seconds per attempt | CLI calls |
|---|---|---:|---|---|---|
| [Copy](shape.json) | c8a88e3 | 2/2 | 85,323 / 82,839 | 28.1 / 27.0 | 10 / 8 |
| Copy | 10d6388 | 2/2 | 81,857 / 96,323 | 26.6 / 35.3 | 6 / 9 |
| [Verification](shape-verified.json) | c8a88e3 | 1/2 | 61,646 / 136,392 | 23.8 / 44.1 | 6 / 10 |
| Verification | 358572b | 2/2 | 45,225 / 45,262 | 18.5 / 18.9 | 3 / 3 |

Copy alone increased median total tokens by 6%. Separate detail renders overlapped the first round. With verification, both agents finished after help, inspection and one edit with delivery. One prior agent used a full replacement successfully. The other exhausted the call budget without saving. All seven successes produced identical GLB and PNG hashes. These tiny samples include cached input and cannot establish a general speed or billing advantage.

The checker accepts either save method and compares the whole scene, vertex positions of all twelve seats, regenerated files and undo. A failed attempt causes a nonzero exit even when the JSON report is complete.

Build each version separately with `cargo build --locked --release --features web-export --manifest-path native-agent/Cargo.toml`. Keep the previous binary outside the target directory. From the studio root, use the updated release and run

```sh
AGENTIC3D_BASELINE=/absolute/path/to/prior node benchmarks/catalog/setup.mjs shape
# Give one fresh agent per folder shape.txt with HOME replaced by that folder.
node benchmarks/catalog/check.mjs --shape HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```

These separate close-ups use the [pendant example](../../native-agent/README.md#change-one-part-without-changing-a-shared-shape) and a temporary camera override. The flatter upper rim is easiest to see along the front edge.

| Original | Revised |
|---|---|
| ![Original setting](seat-before.png) | ![Revised setting](seat-after.png) |

```sh
for v in 2 3; do
  jq -n --argjson v "$v" '{revision:$v,width:640,height:480,samples:128,sampler:"split",denoise:"guided",inline:false,changes:{camera:{eye:[18.6,-4.9,6.5],target:[15.93,0,2.04],span:2.92}}}' | "$agent" render -
done
```

## Two deliveries with visual review

Each fresh agent received the [initial brief](review.txt) to give the pendant a rose finish. After it returned the bundle and inspected the image, the same agent received an [unannounced revision](review-change.txt) requiring a private extrusion and platinum finish on one setting. Each turn allowed ten commands and three minutes. The checker compares the PNG bytes returned to the agent in each turn with the delivered image. This establishes image access. Interpreting the image still requires judgment.

The checker also verifies both revision snapshots, manifests, GLB and PNG regeneration, all twelve seat meshes for the local edit, and undo from the final revision. Time sums active turns and excludes the gap between them. Tokens include cached input, tool calls and unsuccessful attempts. Each round ran four agents concurrently on one machine, previous build first and last. No manual repairs were made.

For reproduction, build separate release binaries with web export as above. Run the following from the studio root.

```sh
AGENTIC3D_BASELINE=/absolute/path/to/prior node benchmarks/catalog/setup.mjs review
# Send review.txt to a fresh agent per folder, substituting its path for HOME.
# After each first response, record the boundary for that folder.
wc -l < "$folder/calls" > "$folder/first-count"
# Send review-change.txt to each original session and wait for completion.
node benchmarks/catalog/check.mjs --review HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```

For the first round, command boundaries were reconstructed from the second help call in each wrapper log. The second round recorded counts before sending each follow-up.

| Round | Build | Passed | Total tokens | Active seconds | Rejected commands |
|---|---|---:|---|---|---|
| [Private copy](review.json) | c8a88e3 | 2/2 | 182,246 / 214,186 | 56.8 / 65.4 | 1 / 1 |
| Private copy | 6035e2f | 2/2 | 182,100 / 211,012 | 54.3 / 60.0 | 0 / 2 |
| [Scalar diff](review-diff.json) | 6035e2f | 2/2 | 215,824 / 196,158 | 61.0 / 55.5 | 1 / 1 |
| Scalar diff | 65b0b10 | 2/2 | 196,130 / 165,095 | 52.9 / 46.6 | 0 / 0 |

All sixteen deliveries passed. The first round saved just 0.8% of median tokens. In the second round the native diff receipt and revised help reduced median total tokens by 12.3% and active time by 14.6%. Both builds used the same copy feature in that round. Two agents per arm cannot establish a general advantage, distinguish help from receipt effects or predict billed cost. This is an internal comparison. The later SHA-256 read-back change was outside these runs.

| Delivered review image | Separate quality render |
|---|---|
| ![Eight samples](review.png) | ![128 samples with guided denoising](review-final.png) |

The platinum rim sits near four o'clock. The small bevel is hard to judge at this scale. The whole pendant fits, but colored noise obscures the stones at eight samples. The separate render uses revision 4 with `{"width":800,"height":600,"samples":128,"sampler":"split","denoise":"guided","inline":false}`. The higher sampling and denoising make the center facets easier to see. Edges still look angular around the bail.

## Repairing a draft without losing approved changes

The [same brief](repair.txt) starts from the animated carriage in revision 2 and a draft in revision 3. Only a private enamel finish on the payload and one animation key are approved. The agent must diagnose the mistakes, undo them, preserve the approved work and deliver revision 4 within ten studio commands and three minutes. No manual repairs were made.

[Setup](setup.mjs) moves the cap in the first round. Later rounds delete it. Both versions of the draft also change brass roughness and camera framing. The [checker](check.mjs) compares every field against a separately constructed target, samples the sled at two seconds, checks cap placement and materials in the GLB, verifies the manifest and regenerates the files. It restores the faulty draft on a private database copy to check undo. A correct bundle delivered over budget fails the task.

| Draft and round | Build | Passed | Total tokens per attempt | Active seconds | Studio calls |
|---|---|---:|---|---|---|
| [Moved cap](repair.json) | 5d08247 | 2/2 | 57,489 / 57,212 | 19.4 / 19.0 | 4 / 4 |
| Moved cap | 595361c | 2/2 | 57,532 / 45,173 | 20.5 / 14.4 | 4 / 3 |
| [Missing cap](missing.json) | 5d08247 | 0/2 | 139,215 / 82,604 | 41.9 / 29.1 | 10 / 11 |
| Missing cap | 595361c | 2/2 | 139,534 / 109,137 | 41.3 / 32.6 | 10 / 10 |
| [Deletion paths](missing-paths.json) | 595361c | 1/2 | 125,975 / 83,266 | 36.0 / 24.8 | 11 / 6 |
| Deletion paths | d266017 | 2/2 | 70,092 / 57,380 | 23.9 / 18.1 | 5 / 4 |
| [Deletion paths repeat](missing-repeat.json) | 595361c | 2/2 | 83,693 / 109,040 | 29.0 / 37.6 | 9 / 10 |
| Deletion paths repeat | d266017 | 2/2 | 70,059 / 70,066 | 20.9 / 21.5 | 5 / 5 |

Selective restore in 595361c saved 10.5% of median total tokens on the moved cap. With a deletion, both new agents used the entire command budget. One 5d08247 agent never saved. Another saved correctly but used eleven commands.

The last two rounds isolate the addition and removal paths in d266017. Across four attempts per build, 595361c passed three and d266017 passed four. The one overrun produced the correct files. Including every attempt, median total tokens fell from 96,366.5 to 70,062.5 (27.3%), uncached input from 4,958 to 3,883 (21.7%), and elapsed time from 32.52 to 21.21 seconds (34.8%). All fifteen completed bundles across the four rounds had matching GLB and PNG hashes. These small samples on one machine measure this repair workflow. Total tokens include cached input and do not measure billed cost. The first round's fourth session started later because of the concurrent agent limit.

| Draft with missing cap | Corrected framing, finish and cap |
|---|---|
| ![Draft carriage](repair-3.png) | ![Restored carriage](repair-4.png) |

These additional views use the saved revisions at 480 × 320 with 32 split samples and guided denoising. The green enamel is retained. The verifier independently checks that the sled reaches x = 23 at two seconds.

Build each release with web export as above. Prepare four isolated projects with the previous binary first and last. Supply a fresh medium-effort agent per folder the same [brief](repair.txt) with HOME replaced by the folder path. Use `repair` for the first round and `missing` for the other rounds.

```sh
AGENTIC3D_BASELINE=/absolute/path/to/prior node benchmarks/catalog/setup.mjs missing
node benchmarks/catalog/check.mjs --missing HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```

The checker exits nonzero if an attempt fails, preserving the JSON report on stdout. The first two rounds compare 5d08247 against 595361c. The last two compare 595361c against d266017.

## Repairing a pendant

The [pendant brief](pendant.txt) repeats the missing-part test on jewelry. The draft drops a setting, widens the diamond table and roughens the gold. A private pink tint and tighter framing must survive. Each agent sees only its own CLI. Both builds offer selective restore. On this draft, the older build reports an incomplete comparison. The newer build lists the missing setting alongside the field changes.

[First round](pendant.json) and [repeat](pendant-repeat.json) used four fresh medium-effort agents each, launched concurrently in prior, updated, updated, prior order. No human repairs. All eight generated identical PNG and GLB hashes and passed the source and undo checks. One prior attempt took 11 CLI calls, exceeding the ten-call limit. Its cost remains in every aggregate.

| Measure across four attempts each | 595361c | d266017 |
|---|---:|---:|
| Within ten calls and three minutes | 3/4 | 4/4 |
| Median total tokens including cached input | 130,429.5 | 63,196 |
| Median elapsed seconds | 75.26 | 38.65 |
| Median CLI calls | 10 | 4.5 |
| Total uncached input | 31,004 | 31,076 |
| Total output | 3,939 | 1,936 |
| All tokens divided by passes | 170,141 | 63,376 |
| All agent seconds divided by passes | 99.4 | 41.0 |

Median total tokens fell 51.5% and median elapsed time fell 48.6%. The second round ran slower for both builds. Concurrent scheduling and caching affect these figures. Uncached input rose slightly overall, so these measurements do not establish a billing reduction. Reading the final replies separately, one prior agent and all four updated agents named the missing seat, cut change and roughness change. Only the over-budget prior agent named all three. This small study measures repair of an existing design. It does not assess original modeling, visual preference or performance against another engine.

| Draft | Repaired |
|---|---|
| ![Matte gold draft](pendant-3.png) | ![Recovered setting, polished gold and restored cut](pendant-4.png) |

These views use 512 × 384, 64 split samples and guided denoising outside the timed run. The timed deliverable uses 320 × 240 and four CPU samples. The checker validates the entire saved source, every part's exported vertex positions against revision 2, the restored seat material, private and shared glass, bundle checksums, image regeneration, GLB regeneration and undo. It scores delivery separately from the agent's written explanation.

Build 595361c and d266017 with web export. Use the same four-agent procedure as the carriage test for each round, substituting the pendant brief.

```sh
AGENTIC3D_BASELINE=/absolute/path/to/prior node benchmarks/catalog/setup.mjs pendant
node benchmarks/catalog/check.mjs --pendant HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```

## Recovering a batch edit

Using the [same pendant brief](pendant.txt), the draft now raises all 12 seats by 0.2 mm instead of removing one. Its 16 changed fields include the seat heights, gold roughness, diamond table ratio, private material link and framing. The new tint definition is checked separately. The verifier compares each exported part's world transform and vertex positions with revision 2 and checks the editable scene, delivery checksums, regenerated files and undo. Reporting the problem is scored separately from producing the correct files.

In the [first four trials](batch-roots.json), 595361c returned only an incomplete result and e7d9f9b named the four affected sections. All four agents used the full ten calls. Median tokens rose from 109,661.5 to 120,645. Neither agent with the section list identified all the individual edits in its reply. The builds also differ in how they handle missing entries. This draft has no deleted parts.

The [second round](batch.json) and [repeat](batch-repeat.json) isolate the larger report in f5d3d01. The full set of changes fits in 1 KiB. Each round launched four fresh medium-effort agents concurrently with the earlier build first and last. No human intervened. All eight delivered identical GLB and PNG hashes within the budget. Reading the replies separately, three previous and four updated agents named all three types of damage.

| Measure across four attempts per build | e7d9f9b | f5d3d01 |
|---|---:|---:|
| Median total tokens including cached input | 109,481 | 57,916.5 |
| Median elapsed seconds | 34.40 | 19.57 |
| Median CLI invocations | 10 | 4 |
| Total uncached input | 21,225 | 14,813 |
| Total output | 3,472 | 1,780 |
| Failed commands | 1 | 0 |

Median total tokens fell 47.1% and elapsed time fell 43.1%. These small runs on one project measure agent repair effort. Scheduling, cache reuse and differing agent strategies affect costs. There was no billed price or blind visual comparison.

Build both Rust releases with web export. Use the four isolated folders in printed order, giving one fresh agent per folder the pendant brief with HOME substituted. For the first four trials set the two variables to 595361c and e7d9f9b respectively. For the other rounds use e7d9f9b and f5d3d01.

```sh
AGENTIC3D_BASELINE=/absolute/path/to/prior AGENTIC3D_CANDIDATE=/absolute/path/to/new node benchmarks/catalog/setup.mjs batch
node benchmarks/catalog/check.mjs --batch HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```
