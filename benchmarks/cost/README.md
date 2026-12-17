# Pip cost study

## Revise a glass panel

The [Solara test](panel.mjs) lowers the third glass section from 11.8 to 10.8 in source coordinates. Each scripted client knows the part ID, section count, target index and winning recording. Both inspect the saved revision and deliver the edit with the same indexed MCP scope. The first client requests the four sections individually in one call because the complete array exceeds the 512-byte selection limit. The second uses a single pointer to read and write the station height.

| Serialized tokens | Replace sections | Update one number |
|---|---:|---:|
| Scoped discovery | 438 | 438 |
| Inspection | 663 | 81 |
| Edit and playable delivery | 752 | 253 |
| Total | 1,853 | 772 |

The [counts](panel.json) at bcdb3b8 use o200k_base and normalized receipt paths. This saved 1,081 tokens (58.3%) across three exchanges. Both outputs contain the same project, replay, HTML and final PNG. The test checks that the changed frame differs from the original, that a temporary preview agrees with the committed revision, that the replay wins with score 2 at tick 264 and that undo restores the original. Setup and independent checks are excluded. This measures scripted messages and leaves actual model usage, discovery of the correct part and elapsed time unmeasured.

Adding the shape search hint later cost 18 more discovery tokens per arm (1,871 / 790 total). The [fresh-session study](../recovery/README.md#finding-and-revising-a-glass-panel) tests discovery without supplying a part ID.

Build the release native host and [WebAssembly player](../../native-agent/README.md#save-a-playable-revision) with web export enabled, then run `uv run --script benchmarks/cost/discovery.py panel`.

## Playable game revisions

The [MCP benchmark](game.mjs) recolors a material in a saved game. Each arm knows the patch and winning inputs. Separate calls save the edit and then invoke export_game. The combined call requires a winning package before the revision can commit. Both return file paths without inline images.

| Game | Compact separate | Compact combined | Indexed separate | Indexed combined |
|---|---:|---:|---:|---:|
| Orchard | 1,192 | 1,162 | 644 | 606 |
| Glide Relay | 1,215 | 1,185 | 667 | 629 |
| Porter | 1,159 | 1,129 | 611 | 573 |

[Counts](game.json) from 12baa81 include one scoped listing with the same six operations plus the measured requests and responses on the same build. File paths are normalized to basenames. Combined delivery saved 30 tokens with compact discovery and 38 with indexed discovery. The latter exposes less detail, and the script needs no argument lookups. These o200k_base counts exclude setup, verification, reasoning, unexpected edits, retries and billing.

Compared to commit 623bcc9, each indexed exchange grew by 76 tokens to explain timing recovery. Compact exchanges shrank by 13 tokens after sharing the delivery instructions across write tools. See [fresh agent trials](../recovery/README.md) for the case where the original controls stop working.

The [turn recovery build](game-turn.json) adds 23 tokens to both indexed and compact listings compared with 12baa81. HTML hashes change when the player is rebuilt, so response counts also vary. The combined command still saves 38 indexed tokens and 30 compact tokens.

After each run the harness compares the entire saved scene with the expected edit, replays the exported files, checks the outcome, undoes the edit and compares the restored scene. HTML and PNG bytes must match across all four arms. The [browser check](../../tools/web-player-parity.mjs) tests actual playback separately.

```sh
cargo build --locked --release --manifest-path native-agent/Cargo.toml --features web-export
cargo build --locked --release --manifest-path native-agent/Cargo.toml --target wasm32-unknown-unknown --example web_player --features web-export
uv run --script benchmarks/cost/discovery.py game
```

## Saved project import

A fresh Rust MCP workspace imports a stored project and recolors one known material. The [script](library.mjs) counts scoped compact tool discovery, requests and responses through the new revision. Both clients know the target material. The inline client gets the JSON for free and sends one edited scene. The library client lists IDs, reads the target color and SHA-256, then pins that digest and patches the material during import.

| Project | Inline tokens | Library tokens | Reduction |
| --- | ---: | ---: | ---: |
| Assembly | 1,122 | 1,025 | 8.6% |
| Desk lamp | 80,590 | 1,043 | 98.7% |
| Revised desk lamp | 85,921 | 1,061 | 98.8% |

[Recorded counts](library.json) use o200k_base on serialized tool messages. Independent checks reopen the revision and compare the full scene, GLB bytes and a 192 × 128 four-sample PNG for each pair. All matched. Verification calls are outside the measured import. The library requires a [host-provided copy](../../native-agent/README.md#start-from-a-saved-project) and two extra calls. These savings apply to resending existing geometry through MCP. Initial model creation, shell pipelines that can already pipe local files, actual model billing and wall time are outside this test.

```sh
cargo build --manifest-path native-agent/Cargo.toml --release --locked --features gpu
uv run --script benchmarks/cost/discovery.py library
```

## Studio lighting search

[Run the example](../../native-agent/README.md#search-studio-lighting) to compare the authored panels with six camera-relative additions. This 288 × 192 ring study uses 48 samples per tile, guided denoising and target brightness 165. The fourth tile scored 99.955, with the seventh close behind at 99.952. Visible grain remains near the facets and in the reflections. The score measures foreground brightness, contrast, clipping and shadow detail.

![Ring with original, soft left, strip left and side left lights above, then soft right, strip right and side right](studio.png)

The [matched preview comparison](rigs.mjs) uses smaller 128 × 96 images with eight progressive samples, filmic mapping and default metering. After building the native release and installing the project dependencies, run `uv run --script benchmarks/cost/discovery.py rigs`. Four alternating pairs per scene used two persistent MCP servers on Apple Silicon. The TypeScript host calls the standalone CPU tracer. The Rust host calls the same C++ kernel in process, builds the geometry acceleration structure once and scores all seven traces with a shared mask. The full host may also retain the unadjusted exposure as an extra candidate from the same trace.

| Scene | Full host median ms | Native median ms | Full host tokens | Native tokens | Native sheet tokens |
|---|---:|---:|---:|---:|---:|
| Lamp | 191.2 | 106.2 | 407 | 121 | 339 |
| Ring | 937.2 | 424.9 | 427 | 122 | 346 |

Timing covers the winner-only request through receipt of the path. [Counts](rigs.json) use serialized o200k_base messages with normalized paths and IDs. The original host sends an edit patch. The native host sends a render ID for saving. Neither includes inline images, discovery, scene setup, delivery or model reasoning. Full discovery grew by 46 tokens. The sheet column measures a separate native request including all shot references.

The first ring pair matched in every RGB channel. The lamp winners scored 99.987 and 99.978 with mean absolute channel difference 0.011 and peak 30 on a 0–255 scale. These preview results do not establish a visual preference. The native search supports final-quality checks below. Extra camera-fill refinement remains available in the full host.

## Derive loft placement

[One scripted housing edit](loft.mjs) used [132 serialized tokens instead of 151](loft.json) with derived placement, a 12.6% reduction. The request fell from 130 to 111 tokens. Each response used 21. Both saved the same placement, exported one 40-triangle solid in faceted STEP and STL, and produced identical STL data after the header. The measurement excludes setup and verification. It covers one MCP exchange and does not predict total agent usage. Reproduce with `uv run --script benchmarks/cost/discovery.py loft` after building the release CLI.

## Derive sweep placement

Run `uv run --script benchmarks/cost/discovery.py bands` after a release build. The [serialized counts](bands.json) cover one MCP replacement with `select:[]` per input. Each reply used 21 tokens. The shorter request omits only position and dimensions on sweep bands whose original transforms came from the authored path.

| Desk lamp | Bands | Explicit request | Derived request | Tokens saved |
|---|---:|---:|---:|---:|
| Original | 63 | 79,818 | 77,643 | 2,175 |
| Revised | 69 | 85,150 | 82,657 | 2,493 |

The [harness](bands.mjs) checks saved placement, validates the GLBs, compares indices, positions, normals and world matrices and requires byte-identical 192 × 128 preview PNGs at four samples. Those validation calls are outside the counts. These are two full replacements of existing projects. The 2.8% reduction measures serialized request traffic and says little about authoring time or model billing.

[Revised lamp](../lamp/native-bands.png) rendered with the native CLI at 600 × 600, 192 progressive samples, robust denoising, filmic mapping and 1.45 EV. This separate illustration uses the derived placements.

## Package an approved preview

Run `node benchmarks/cost/review.mjs /tmp/allegra.html` with a release CLI to repeat [four paired trials](review.json). Each trial starts with a fresh project and a 240 × 160 Allegra preview at 24 samples. The timer covers the CLI invocation that promotes the preview, commits the revision and writes the delivery. It excludes creating and reviewing the original preview. Pair order alternates.

| Delivery request | Median elapsed |
|---|---:|
| Product settings plus explicit matching render settings | 436.6 ms |
| Product settings only, reuse approved PNG | 27.2 ms |

All eight deliveries had identical SHA-256 values for the scene, PNG, GLB and offline page. The time saved depends on render cost and applies only when retaining an approved image. The macOS ARM64 release binary with GPU support grew from 7,322,672 to 7,520,880 bytes. The embedded browser viewer uses Three.js and runs locally.

## Compare camera fill powers

Run `node benchmarks/cost/fill.mjs benchmarks/cost/allegra-fill.png` after building the release CLI. The [five project results](fill.jsonl) compare the original and one added panel against the same pair plus four power levels. Both use the [verification settings](../../examples/verified-studio.json) below, rechecking every candidate at its preview exposure. The same two shots matched byte for byte across searches. Each search builds two acceleration structures. The wider search used 12 traces instead of four.

| Project | Single fill search score | Sweep score | Winning power |
|---|---:|---:|---|
| Lamp | 99.80 | 99.80 | Original |
| Animation | 85.08 | 86.29 | 4× |
| Openwork | 93.64 | 94.95 | 4× |
| Allegra | 90.32 | 90.84 | 0.5× |
| Stereo | 93.24 | 93.95 | 0.25× |

The score measures luminance, contrast, clipping and shadow detail. It cannot establish visual preference. The ring preview preferred quarter power and the final pass preferred half. Differences are subtle and the floor still shows bright speckles at 24 samples.

![Allegra lighting in row order, original, standard, half, double, quarter and quadruple](allegra-fill.png)

## Recheck lighting at delivery resolution

[The native verification request](../../examples/verified-studio.json) tests all seven setups at 96 × 64 and four samples. It then rechecks the original panels and two leading alternatives at 240 × 160 and 24 samples. The reference rechecks all seven with the same exposures and subject. Both use progressive sampling, guided denoising and filmic tone mapping.

| Project | Preview leader | Three finalists | All seven | Median ms for three / seven | [Tool tokens](shortlist.json) for three / seven |
|---|---|---|---|---:|---:|
| Lamp | Soft left | Original | Original | 287 / 693 | 257 / 416 |
| Vane at 1.25 s | Side left | Side left | Side left | 191 / 458 | 264 / 422 |
| Openwork | Side right | Side right | Side left | 744 / 1,642 | 257 / 414 |
| Ring | Side right | Side right | Side right | 1,401 / 3,092 | 260 / 420 |

![Final lamp candidates with original panels, soft left and side left](lamp-verified.png)

The original lamp lights scored 99.80 at delivery resolution. Soft left dropped behind at 98.81. On the openwork model the full search found a 95.59 setup versus the shortlist's 95.40. Its winning setup ranked fourth among the preview alternatives. Use `alternatives:6` when every studio setup needs review. The score measures brightness, clipping, contrast and shadow detail. It cannot determine which look a viewer prefers.

Run `uv run --script benchmarks/cost/discovery.py shortlist` with the native release build and project dependencies. The [script](shortlist.mjs) times three alternating pairs per fixture on one warm MCP server, including both passes and sheet creation. These Apple Silicon results exclude import, listing, inline images, model inference and verification of saved files. Counts use serialized o200k_base tool messages with normalized paths and IDs. All shared finalist PNGs, scores and exposures matched. Each selected frame was saved by ID and replayed from its manifest against the saved revision. This comparison holds the preview exposure fixed. A new automatic exposure search at delivery resolution can produce different images.

## Six finishes in one render request

[Run the comparison](../../native-agent/README.md#compare-materials-and-lights) to inspect the six colors below at 384 × 256 and 96 samples per tile. Noise remains around the stone edges and the front shadow.

![White, champagne, pink, lavender, blue and mint under fixed lights](band.png)

The [preview benchmark](variants.mjs) uses 192 × 128 and eight samples per tile. Run `uv run --script benchmarks/cost/discovery.py variants` after building the release CLI. Four alternating pairs in one MCP server on Apple Silicon produced identical PNG bytes and metrics for each tile. Each batch also writes a comparison PNG.

| Preview | Calls | [Serialized tokens](variants.json) | Median ms | Trials in ms |
|---|---:|---:|---:|---|
| Separate | 6 | 1,301 | 733 | 729, 737, 737, 716 |
| Batch | 1 | 466 | 519 | 530, 509, 542, 504 |

This saves 64.2% of serialized o200k_base tokens and 29.1% of median elapsed time in this preview. The timer covers calls through receipt of paths. Counts normalize paths, IDs and elapsed times. Both modes exclude setup, listing, inline images, model inference and review. The full listing grew by 67 tokens. Six traces still run, so savings from sharing geometry and BVH construction may shrink at higher sample counts.

## Save a selected preview

The [save benchmark](pick.mjs) compares reconstructing the edit and tracing again with [saving by render ID](../../native-agent/README.md#save-a-reviewed-preview). Both paths commit a new revision and deliver matching scene JSON, PNG and GLB bytes. Run `uv run --script benchmarks/cost/discovery.py pick` after the native release build.

| Project | Edit tokens | Pick tokens | Edit median ms | Pick median ms |
|---|---:|---:|---:|---:|
| Sky blue ring | 134 | 117 | 114.1 | 6.8 |
| Vane at 1.25 s | 128 | 117 | 11.4 | 2.2 |
| Lantern Run winning frame | 340 | 117 | 24.6 | 6.1 |

Four alternating pairs per project used one warm Apple Silicon MCP server per fixture at 192 × 128 and eight samples. Timing starts after the preview exists and ends at the save response. The script validates GLBs, compares output bytes and restores the initial scene outside the timer. [Serialized counts](pick.json) normalize paths and IDs, retaining a representative full ID for the reference. The largest savings came from avoiding a second copy of the replay inputs in the request. Picking still runs the simulation to verify the pose. These figures exclude model inference, reviewing the previews and rendering at another resolution.

[Reopen the playable example](../../native-agent/README.md#choose-an-animation-or-replay-frame). The integration tests reload the saved project in a fresh workspace, reproduce the PNG and GLB, and check that the original inputs still win.

## Native revision baseline

On [dfe822e](https://github.com/AleksandreJavakhishvili/agentic3d/commit/dfe822e), the [revision script](revision.mjs) measured the same edits through two response modes of the existing Rust MCP server. Each run opens an isolated history, imports the fixture, inspects the current color, edits it, exports GLB, replays any game and restores the original revision. The selected mode asks for just the material color on inspect, edit and restore. Both modes produced byte-identical validated exports per project. The loader checks the revised color on the exported meshes. Both game recordings must win.

| Existing project | Full responses | Selected responses |
|---|---:|---:|
| Allegra stone | 988 | 246 |
| Beacon Steps hood material | 9,888 | 642 |
| Harbor Porter cargo | 8,717 | 569 |
| Total | 19,593 | 1,457 |

[Counts by call](revision.json) use o200k_base on serialized MCP tool arguments and results. Temporary export paths are normalized. Fixture import, tool discovery, model reasoning, images and initial creation are excluded. This scripted comparison assumes the material path is known. The 92.6% difference measures message volume. A matched fresh-agent trial is still needed to measure total cost, time and quality.

Reproduce from the studio root with the project dependencies installed.

```sh
cargo build --locked --manifest-path native-agent/Cargo.toml --release --features gpu
uv run --script benchmarks/cost/discovery.py revision
```

## Discover the material before editing

The same script now starts two additional runs with a material kind (glass) or a part ID (hood or crate). Lookup reads the small ring palette or follows the part’s material pointer to its color with two targeted inspections. Find resolves the same information in one search and reports shared usage. Both change the whole material, including any other users. All four modes must export identical bytes for each fixture.

| Workflow through undo | Pointer lookup | Find |
|---|---:|---:|
| Allegra | 282 | 256 |
| Beacon Steps | 704 | 663 |
| Harbor Porter | 630 | 584 |
| Total | 1,616 | 1,503 |

The three exchanges together save 113 serialized tokens and two calls. The native inspect tool definition grew from 109 to 155 tokens in compact JSON with o200k_base. Paying for it once per independent session adds 25 tokens overall across these three tasks. With one shared listing the saving is 67. Search includes roughness and optical properties after a [fresh-agent retry](../catalog/README.md). Actual model usage depends on the client and its caching.

## Tool listing plus revision

The [native server](../../native-agent/README.md#load-argument-details-on-demand) supports independent choices of tool scope and schema detail. The [script](revision.mjs) counts one `tools/list` exchange per fresh session and the same Find workflow. Scoped sessions include replace, inspect, edit, export_glb and restore, plus replay_game for both games. Compact sessions also call `describe` for edit.changes and, on games, replay_game.inputs. The script checks tool names, recovered fields, identical normalized workflow messages, matching GLB bytes, winning replays and undo.

| Session | All tools | All compact | All indexed | Scoped | Scoped compact | Scoped indexed |
|---|---:|---:|---:|---:|---:|---:|
| Allegra | 7,362 | 2,558 | 996 | 2,080 | 1,185 | 755 |
| Beacon Steps | 7,769 | 3,099 | 1,544 | 3,505 | 1,861 | 1,323 |
| Harbor Porter | 7,690 | 3,020 | 1,465 | 3,426 | 1,782 | 1,244 |
| Total | 22,821 | 8,677 | 4,005 | 9,011 | 4,828 | 3,322 |

[Indexed MCP](../../native-agent/README.md#index-all-commands) exposes invoke and describe. Both light listings use the same schema lookups. The benchmark counts each invoke envelope before removing it for parity checks. Compared with all compact sessions, indexed sessions reduced total traffic by 53.8%. Listing responses fell from 2,101 to 511 tokens. Each wrapped operation added seven tokens in this sample, so around 227 calls without a new listing would exhaust that saving. Extra schema lookups shorten that interval. The client sees one permission boundary for all operations in invoke.

[Serialized o200k_base counts](revision.json) fell 62.0% with all tools available and 46.4% within the scoped set. The all-tool listing response alone fell from 7,100 to 2,101 tokens. More schema lookups can erase savings. Scoping requires knowing the tool set upfront. The study excludes configuration, connection setup, JSON-RPC framing, fixture import and model work. Clients that cache or defer tools may see different results.

## Native delivery in one call

The [bundle benchmark](bundle.mjs) starts from a saved project, requests a guided 128×96 PNG at four samples and exports the same pose as GLB. The last column also saves editable source, effective settings and SHA-256 checksums. It returns a manifest path and identifiers. Use this mode when local files are the deliverable. A remote agent that needs visual feedback still has to obtain the image.

| Workflow | Separate with inline PNG | Separate without inline PNG | Bundle without inline PNG |
|---|---:|---:|---:|
| Allegra with a temporary stone color | 17,734 | 275 | 83 |
| Vane at 1.25 seconds | 16,775 | 237 | 73 |
| Porter winning replay | 19,601 | 331 | 99 |
| Total | 54,110 | 843 | 255 |

[Per-call counts](bundle.json) use o200k_base on serialized MCP requests and results, normalizing paths, render IDs and elapsed times. The first column counts base64 as text. Most clients handle image inputs separately, so this column cannot predict model usage or charges. With inline images disabled on both sides, combining delivery saves 69.8% of message tokens and three calls. This excludes tool discovery, project setup, image review, verification and agent reasoning. The bundle option alone costs 28 tokens per full listing in the revision study.

Every bundle must match the separate PNG and GLB byte for byte. The verifier reads each digest, independently validates and loads the GLB, reimports the editable scene and checks both regenerated files. The original replay must win. Reproduce with `uv run --script benchmarks/cost/discovery.py bundle` after the release build above.

## Edit and deliver together

The same [script](bundle.mjs) also compares one saved material edit plus a separate bundled render with [deliver on the edit](../../native-agent/README.md#save-and-deliver-in-one-call). Both workflows suppress scene echoes and inline images. Verification checks the entire edited scene, the PNG and GLB against independent calls, and undo on all three projects.

| Workflow | Edit then bundle | Edit with deliver |
|---|---:|---:|
| Allegra | 123 | 105 |
| Vane at 1.25 seconds | 130 | 112 |
| Porter winning replay | 155 | 136 |
| Total | 408 | 353 |

Normalized serialized traffic fell 13.5% and six calls became three. The combined receipt also lists filenames next to the manifest. The study excludes initialization, verification, undo and tool discovery. Adding deliver to three commands grew the all-tool listing by 217 tokens, compact by 111 and indexed by 30. For a single edit these increases exceed the measured per-edit message savings. See [fresh CLI trials](../catalog/README.md#save-and-deliver) for model usage.

## Earlier studies

The [headphones study](../headphones/README.md) compares three independent artists and tests two exposure options on each fixed Agentic3D design.

The [desk lamp study](../lamp/README.md) measures both initial delivery and a client revision by fresh agents.

Two different questions need separate measurements. The artist comparison measures complete Codex tasks. The renderer comparison uses the same geometry in both engines and removes agent work from the timing.

Run `node benchmarks/cost/dashboard.mjs` for `../Agent cost.html` with the image pairs, editable token rates and renderer timings. The report works offline.

The [radio authoring trial](brief/README.md) compares a fresh agent using the Compose guide with one receiving the runnable starter inline. It includes the original part-budget failure and recovered render.

## Discovery token counts

Run `uv run benchmarks/cost/discovery.py` from the studio directory after installing the Node dependencies. The first run downloads the pinned tokenizer and vocabulary. The [collector](discovery.mjs) launches the real CLI and local MCP servers using temporary server workspaces. It performs no model calls. The example asks which material properties a temporary render override accepts.

| Interface | Listing | Follow-up responses | Total tokens | Reduction within interface |
| --- | ---: | ---: | ---: | ---: |
| CLI full help | 285,025 | 0 | 285,025 | baseline |
| CLI compact index, render help, material fields | 1,040 | 578 + 127 | 1,745 | 99.4% |
| MCP full tool schemas | 164,863 | 0 | 164,863 | baseline |
| MCP compact, all commands | 15,125 | 147 | 15,272 | 90.7% |
| MCP compact, inspect + edit + render only | 1,096 | 147 | 1,243 | 99.2% |

Counts use `o200k_base` on CLI stdout including its trailing newline, or compact JSON serialization of the SDK's MCP list and tool results. Full listings already contain the requested fields. Compact MCP retains the individual tool names and resolves `changes.materials.*` with one additional call. The three-command selection deliberately narrows the available tools. [Configuration and examples](../../README.md#agent-access) cover both modes.

These measurements isolate discovery. A client may cache, transform or defer tool schemas. Request messages, protocol envelopes, model output, reasoning, render images and repeated turns are excluded. The earlier Pip tasks below have separate billing counters. This study does not measure a new end-to-end cost advantage over Blender.

## Selected field token counts

Run `uv run benchmarks/cost/discovery.py fields` to reproduce [the counters](fields.json). Each [trial](fields.mjs) loads a checked-in scene into an isolated MCP server, reads exposure and adds 0.25 using the inspected revision. The script checks both values and the revision increment. Full and selected runs use identical fixtures and edits. The selected run requests `/exposure` on both calls.

| Fixture | Full messages | Selected messages | Reduction |
| --- | ---: | ---: | ---: |
| Allegra | 620 | 116 | 81.3% |
| Pip round six | 37,060 | 114 | 99.7% |
| Jade tea service | 55,266 | 116 | 99.8% |

Totals count two compact MCP SDK requests and two results using `o200k_base`. Selection costs 11 extra request tokens per trial. The saving comes from omitting unrelated scene data in both replies. Setup, discovery, transport envelopes, model context and inference are excluded. This measures a narrow read and write when the field name is already known. For open-ended modeling the agent may need the rest of the scene.

## Agent usage

Run `node benchmarks/cost/compare.mjs` to read the [aggregate counters](usage.json). Add three rates per million tokens in the order uncached input, cached input, output. For example, `node benchmarks/cost/compare.mjs 1 0.1 5` uses illustrative weights. Use your own contract rates for money estimates.

| Round | Tool | Calls | Uncached input | Cached input | Output | Total | Example cost units |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | Agentic3D | 9 | 12,899 | 154,799 | 4,107 | 171,805 | 0.04891 |
| 4 | Blender | 2 | 4,930 | 34,861 | 3,882 | 43,673 | 0.02783 |
| 5 | Agentic3D | 5 | 5,696 | 78,202 | 4,049 | 87,947 | 0.03376 |
| 5 | Blender | 5 | 16,239 | 63,255 | 4,399 | 83,893 | 0.04456 |
| 6 | Agentic3D | 4 | 5,173 | 62,395 | 3,794 | 71,266 | 0.03037 |
| 6 | Blender | 1 | 4,635 | 20,907 | 3,713 | 29,255 | 0.02529 |
| 7 | Agentic3D | 3 | 16,508 | 38,542 | 4,668 | 59,718 | 0.04370 |
| 7 | Blender | 1 | 14,423 | 10,663 | 3,825 | 28,911 | 0.03461 |

[Round seven](../pip/round7/README.md) measured script authoring only. The coordinator ran both scripts after handoff. Both passed on first execution. With observed caches and example weights, Agentic3D cost 26.3% more. With all inputs priced as uncached the estimates are 0.07839 and 0.04421 respectively. Different task boundaries limit comparisons across rounds.

Each row uses the last cumulative token counter from one completed, isolated artist task on the same model. Calls count outer tool invocations, including polls. Output already includes reasoning. Cached input is part of input. Total counts every token, including repeatedly cached context. These figures include tool and system context, instructions and error correction. They exclude orchestrator, reviewer, SDK development and benchmarking work. No dollar invoice was available. Cache state differed across agents. The example weights make Agentic3D 75.8% more expensive in round four and 24.2% less expensive in round five. Equal token weights make it 4.8% more expensive in round five.

For a new isolated task run `node tools/agent-cost.mjs /path/to/single-task.jsonl` with the same optional rates. The tool reads only the named file and prints aggregate counters. Keep raw logs outside the repository. The tool rejects incomplete and multi-turn sessions, mixed models, inconsistent totals and explicit cache-write usage.

The [fourth round](../pip/round4/protocol.md) Agentic3D artist spent seven calls discovering the API. [Round five](../pip/round5/README.md) supplied a short SDK guide and required two validation fixes. Agentic3D used 48.8% fewer total tokens than its previous run. The tasks have different instructions, cache histories and implementations. One pair per round cannot establish a causal effect or population advantage. Review quality before choosing a tool on price.

The CLI and dashboard also calculate two counterfactual prices. The matched column gives both tasks the same cache share, calculated as their combined cached input divided by combined input. The cold column prices every input token at the uncached rate. Neither changes the recorded token counts. At the example rates, round five shifts from a 24.2% saving to a 2.0% saving with equal cache share (86.6%) and a 2.6% premium with no hits. The artist generated 350 fewer output tokens but processed 4,404 more input tokens. The output includes reasoning, so the difference cannot be attributed solely to API syntax.

[Round six](../pip/round6/README.md) used 2.44× as many total tokens for Agentic3D, including 41,392 additional cached tokens. At the same example rates the premium was 20.1% observed, 36.4% with equal cache share and 96.0% with no hits. Both agents had a short tool guide and were asked to minimize calls. A successful script replay after API fixes has no new agent counter. The scored costs include the original retries.

## Render throughput

The [recorded run](timings.json) used 422,236 triangles on an Apple M5 Max. Median seconds per PNG were as follows.

| Backend | Agentic3D | Blender Cycles |
| --- | ---: | ---: |
| Metal | 0.377 | 2.743 |
| CPU | 10.480 | 10.558 |

Agentic3D completed this Metal job 7.3 times as fast. CPU medians were within 1% and the trial ranges overlap. One host, one scene and three trials give a limited comparison. Other workloads on the host were not controlled.

On an Apple silicon Mac with Blender 4.5.3 and Metal available, run from the studio root.

```sh
BLENDER=/Applications/Blender.app/Contents/MacOS/Blender sh benchmarks/cost/run.sh > timings.json
```

The harness prints a temporary output directory on stderr with paired PNGs and offline comparison pages. It uses the fourth-round Agentic3D scene with both pedestal boundaries closed and the environment disabled. The binary frame supplies identical triangle coordinates, shading normals, material inputs, orthographic camera and three rectangular panel transforms to the adapter. Blender receives an expanded triangle mesh with custom normals. Both render at 1024 square, fixed 64 samples and denoising. This adapter supports the opaque study fixture only. The studio and its runtime never load Blender.

The timer starts with the scene loaded and ends after writing the PNG. Agentic3D includes frame encoding, native process start, rendering and image development. Blender includes Cycles setup inside the render call. Both exclude authoring, host startup and initial scene construction. Each backend has one unscored warmup followed by three measured runs. Compare medians on the same host. The warmup is not a cold-start measurement. Metal kernels may have been compiled previously. BSDFs, light calibration, bounce limits, sampling, denoising and display curves differ. Equal sample counts do not guarantee equal error or visual quality. Wall time gives a compute cost estimate only when multiplied by an applicable machine rate. Energy and billing were not measured.


## CPU acceleration check

The [previous run](timings-before-bvh.json) at 4e511a1 and [new run](timings.json) used the same frame hash. A 12-bin surface-area split replaced median splitting for larger CPU tree nodes. The Agentic3D CPU median fell from 33.694 to 10.480 seconds (3.2× speedup). Cycles also varied from 11.806 to 10.558 seconds between runs. Host load was uncontrolled.

Comparing the old and new Agentic3D CPU PNGs with `pixelDifference` at zero tolerance found 58 changed pixels out of 1,048,576. Peak RGB difference was 2/255 and RMSE was 0.00495 on the 0–255 scale. Traversal order and rounding near coincident surfaces can affect output. Run `TEST_RENDER=1 node --import tsx --test tests/bvh.test.ts` to compare closest hits and bounded shadow rays with a linear scan on synthetic geometry.

## Terrain region token counts

Run `uv run benchmarks/cost/discovery.py terrain` to reproduce [the counters](terrain.json). The [MCP trial](terrain.mjs) generates a 128×128 tile. Each client knows the shape ID and the 8×8 region to level. One reads the full scene to preserve the other samples and replaces the named shape. The other reads the rectangle with `height_region` and supplies one `heightEdits` fill. Both edits request the digest of the resulting height grid. The script checks that the digests agree.

| Workflow | Read request + reply | Edit request + reply | Total |
| --- | ---: | ---: | ---: |
| Full scene read and shape replacement | 9 + 65,927 | 65,588 + 75 | 131,599 |
| Region read and fill | 29 + 299 | 61 + 75 | 464 |

Counts use `o200k_base` on compact JSON for MCP SDK requests and results. They exclude setup, tool discovery, transport envelopes, reasoning and retries. An agent already holding the scene could skip the first read. The write still requires the full grid for shape replacement. This experiment measures one editing operation and makes no claim about end-to-end model cost.

## Lighting recommendation messages

Run `uv run benchmarks/cost/discovery.py lighting` for the [recorded counts](lighting.json). The [trial](lighting.mjs) calls the local compact MCP server twice on the initial ring revision. Each search uses eight 96×64 CPU previews and checks up to two alternative lighting rigs at 192×128. The script verifies identical winning PNG bytes, score, metrics, patch, revision, backend and trace count. The response still points to a saved shot.

| Mode | Request | Response | Total |
| --- | ---: | ---: | ---: |
| Full | 54 | 3,711 | 3,765 |
| Winner only | 58 | 427 | 485 |

In this run, `winnerOnly` reduced the exchange by 87.1%. These are serialized MCP messages counted with `o200k_base`. Generated paths vary. Model work, discovery and image inspection are excluded. Both modes spend the same rendering effort.

## Ringside renderer control

Run `BLENDER=/Applications/Blender.app/Contents/MacOS/Blender sh benchmarks/cost/run.sh ringside` on a supported Metal host. This control generates the existing two-character example with four area lights and an orthographic camera. The two renderers receive the same triangles, normals, material parameters, camera and panel geometry. Each uses its own shading, denoising and color pipeline. This does not measure character authoring.

The [recorded run](ringside-timings.json) used 265,676 triangles at 960 × 600 and 64 samples per pixel on an Apple M5 Max. Medians of three warm trials were 0.222 s for Agentic3D and 2.010 s for Cycles on Metal, and 8.485 s for Agentic3D and 4.652 s for Cycles on CPU. The comparison times the two harness paths, including PNG output. Scene translation and process startup are excluded. System load was uncontrolled. These numbers do not establish equivalent visual quality or general speed.

## Native replay observations

A single [Rust trace](../../native-agent/README.md#inspect-gameplay-in-one-pass) can replace repeated calls that each send the same inline scene. The [benchmark](replay.mjs) requests the player's position, game status, score and any follow camera at six predetermined ticks per game. It checks those fields against six ordinary prefix replays, including the win. The trace also returns matrices, timeline entries and rule counts. The two interfaces provide different extra information.

| Game | Six prefix replays | One trace |
|---|---:|---:|
| Cargo Push | 4,771 | 1,481 |
| Glide Relay | 10,174 | 2,734 |
| Lantern Run | 14,088 | 4,074 |
| Total | 29,033 | 8,289 |

[Counts by message](replay.json) use o200k_base for serialized MCP tool requests and responses. This is a 71.45% reduction across these three scripts. Most savings come from sending each scene once. Glide Relay's trace response alone was larger than all six ordinary responses combined. Use ordinary replay for a single final outcome. The study excludes schema discovery, transport envelopes, prompt history, cache pricing and agent reasoning. It cannot predict a billed cost or a comparison with another engine.

Run from the repository root with npm dependencies installed.

```sh
cargo build --locked --release --manifest-path native-agent/Cargo.toml
uv run benchmarks/cost/discovery.py replay
```

### Reusing a saved game

The same script saves each game once and repeats the trace against its revision. It checks that the entire result matches the inline trace after removing the revision ID.

| Game | Inline trace | Save once | Trace by revision |
|---|---:|---:|---:|
| Cargo Push | 1,481 | 632 | 898 |
| Glide Relay | 2,734 | 1,533 | 1,251 |
| Lantern Run | 4,074 | 1,808 | 2,315 |
| Total | 8,289 | 3,973 | 4,464 |

When the games are already saved, referencing them reduced serialized MCP tokens by 46.1%. Saving and tracing once took 8,437 tokens, slightly more than one inline trace per game. At the same message sizes two traces per game cost 12,901 tokens including setup versus 16,578 inline. This extrapolation assumes identical recordings and response sizes. For one-off checks the inline command also avoids creating a project.

## Action timing search

The [Glide Relay search](../../native-agent/README.md#find-a-reliable-action-tick) evaluated 20 candidate presses and one baseline across four physics configurations. Each run checked that the full Rust CLI report matched the SDK, including the baseline, every success interval and the selected recording. Both implementations used the Agentic3D native rigid solver. The SDK orchestrated the tests in TypeScript using its Rust addon.

| Host | Median for 84 simulations |
|---|---:|
| Rust CLI, new process per search | 76.7 ms |
| SDK, warm Node process | 299.8 ms |

On an Apple M5 Max, the Rust command finished this search 3.91× faster. [Samples](action-search.json) cover ten alternating trials per host after one warmup each. CLI timing includes process launch, input transfer and output parsing. The SDK starts with an evaluated scene, excluding Node startup and scene evaluation. This measures elapsed time for one workload. It provides no estimate of total agent tokens, project cost or performance relative to Blender.

Run from the repository root after installing dependencies.

```sh
npm run rigid:build
cargo build --locked --release --manifest-path native-agent/Cargo.toml
node --import tsx benchmarks/cost/action-search.mjs
```

## Compare four exposures

[Four metering options](meters.mjs) cover visible geometry, automatic backdrop exclusion and luma targets of 185 and 110. One persistent native MCP session per scene runs both workflows four times, alternating order. All PNG bytes and metering reports must match. Each workflow writes four gallery entries. Both omit inline images.

| Scene | Separate calls, ms | One study, ms | Separate tokens | Study tokens |
| --- | ---: | ---: | ---: | ---: |
| Allegra | 2,343.4 | 626.5 | 1,170 | 593 |
| Animation at 1.25 s | 313.3 | 109.7 | 1,158 | 559 |
| Porter replay | 413.7 | 136.2 | 1,341 | 583 |
| Total tokens | | | 3,669 | 1,735 |

[Median wall times](meters-ms.json) include local MCP calls and gallery writes at 384 × 256 with 32 progressive samples, guided denoising and filmic tone mapping on Apple M5 Max CPU. File comparison runs outside timing. [Serialized messages](meters.json) cost 52.7% fewer o200k_base tokens across the three scenes. The study skips repeated settings and returns compact reports. Paths, IDs and elapsed times are normalized. Setup, tool listings, image review and model reasoning are excluded. Adding studies costs 52 tokens per full listing.

After the native release build, run `uv run --script benchmarks/cost/discovery.py meters` from the repository root. Timings in milliseconds go to stderr and message counts to stdout.

## Reusing Metal geometry

The [six-color ring test](metal-reuse.mjs) uses 192 × 128 Metal previews at eight samples in a persistent native MCP session. The [raw timings and PNG hashes](metal-reuse.json) cover two sessions per build in prior, current, current, prior order. Each session includes one initial batch and five repeats. Timings measure client round trips through render and file publication. Hash checks happen outside the timer.

| Apple M5 Max | d7d94ca | With reuse |
|---|---:|---:|
| Geometry builds on first six-color request | 6 | 1 |
| Geometry builds per repeat | 6 | 0 |
| Median repeated batch across ten calls | 145.29 ms | 126.55 ms |

All six colors produced distinct PNGs. Every hash matched the corresponding prior output. Repeated batches took 12.9% less time on this machine. These results include both pipeline and geometry reuse. A fresh CLI invocation starts a new process. Moving vertices or changing their material IDs invalidates geometry reuse.

Build both native releases with `--locked --features web-export,metal`. From studio run `AGENTIC3D_BASELINE=/absolute/path/to/prior node benchmarks/cost/metal-reuse.mjs`.
