# Native Agentic3D

The standalone Rust executable supports versioned scene authoring, rigid physics and animation, CPU rendering and export through the CLI and MCP stdio. Run these commands from the repository root with Rust and a C++20 compiler. Cargo builds the project’s CPU renderer into the executable. No npm installation is needed.

```sh
cargo test --locked --manifest-path native-agent/Cargo.toml
cargo build --release --locked --manifest-path native-agent/Cargo.toml
native-agent/target/release/agentic3d compile_glb < examples/assembly.json
```

Use the absolute executable path with no arguments for an MCP server. On Windows use the .exe suffix. Set `AGENTIC3D_HOME` to a writable directory. The default is `.local` under the working directory. Both interfaces create a unique directory under `exports` for each successful export and return a JSON receipt with the asset path, byte count, instances and distinct geometries. The server accepts one JSON-RPC message per line. Pass `{"source":"<scene JSON>","shot":false}` to `compile_glb`. The CLI reads the scene directly and always omits the shot.

## Submit generated scenes

With Python 3 and the CLI on PATH, run `agentic3d init python > author.py` in a new directory. The command prints the [client source](src/author.py) and the shell redirect writes it. Set AGENTIC3D_BIN to an absolute executable path if needed. The client uses standard input so a Python command failure cannot echo a large scene argument. All geometry, validation, rendering and revision storage run in the native executable.

```python
from author import assembly, finish, part, save, call

scene = assembly("Tile", camera=dict(eye=[12,-24,14], target=[0,0,0], span=24),
                 lights={"key": dict(position=[-9,-14,20], size=12, power=1600, color="#fff6ed")})
brass = finish(scene, "brass", "#cda658", 0.28)
part(scene, "tile", dict(kind="roundedBox", size=[14,10,3], radius=1), brass, [0,0,0])
receipt = save(scene, base=1)
print(receipt["manifest"])
print(call("inspect", select=["/parts/tile/dimensions"]))
```

Use a primitive name and explicit dimensions for a box, cylinder, sphere or cone. A shape dictionary registers a procedural definition under the part name. For shared definitions pass `"procedural"` and `asset="tile"`. The save helper defaults to a preview and accepts delivery overrides such as `width=512, height=512, samples=32, denoise="studio"`. The canonical CPU option is `backend="cpu"`. Saved deliveries also accept `device` as an alias. Supply only one. For later saves pass the previous receipt's revision as base. Keep initial and revised parts separate when you need to change finishes independently. See the [camera replay](../benchmarks/camera/client.py).

For a procedural `roundedBox` with an explicit `size`, native project authoring fills omitted part `dimensions` from that size before saving. Explicit dimensions override it. Later size edits leave saved dimensions intact. This also works inside prefab definitions.

A procedural part uses the bare key. For a profile stored at `shapes.rim`, write `"shape":"procedural","asset":"rim"`. The same rule applies to mesh keys under `assets`. Native project authoring also accepts `shapes.rim` for procedural parts and `assets.rim` for meshes, including prefab parts. Exact keys win. Otherwise the authoring tool strips one matching prefix when the shorter key exists and saves that resolved key. Use direct keys in portable scene files.

## Quick preview

```sh
native-agent/target/release/agentic3d render '{"preview":true}'
native-agent/target/release/agentic3d render '{"preview":true,"denoise":false,"samples":64}'
```

Use the first command for composition and the second to inspect subtle texture. The [speaker comparison](../benchmarks/detail/README.md) shows how much grain smoothing removes. The shortcut sets 320×240, 16 samples, paired sampling and smooth denoising. Pass either dimension independently to override it. The same option works in a saved edit with `"deliver":{"preview":true}`. Explicit options take priority over preview settings, which take priority over settingsFrom. Bundles store the resolved options so a later preset change cannot change those requests.

## Render with Metal

On macOS, install the Swift toolchain available through xcrun and build with the metal feature. The executable embeds the shader and calls Swift directly. The Rust CLI and MCP server default to CPU even with this feature enabled. Select Metal explicitly for stills, lighting comparisons and deliveries. The separate gpu feature controls real-time graphics.

```sh
cargo build --release --locked --manifest-path native-agent/Cargo.toml --features metal
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq -c '{base:1,label:"Band",scene:.,select:[]}' examples/allegra.json | "$agent" replace -
"$agent" render '{"backend":"metal","sampler":"split","denoise":"guided","samples":12,"width":320,"height":240}'
```

The Metal host keeps one compiled pipeline and one geometry entry per process. A matching device and byte-identical vertex buffer allow [geometry reuse](../benchmarks/cost/README.md#reusing-metal-geometry) across variants and persistent MCP calls. Camera, lighting and shading buffers are refreshed. The host skips retention when the vertex buffer and acceleration structure together exceed 64 MiB. The batch receipt's `bvhBuilds` counts fresh builds, including verification passes. Compare [images, timings and reference differences](../benchmarks/denoise/README.md#metal-glass-comparison) before selecting a backend.

### Pipe a large request

Use `agentic3d TOOL -` to read a JSON request from standard input. This avoids shell argument size limits. Commands that require arguments also accept a pipe without the dash. For example, `jq -c '{base:1,label:"Import",scene:.,select:[]}' examples/assembly.json | agentic3d replace` saves a scene in a fresh workspace. For commands that accept empty arguments, including `inspect`, use the dash explicitly so a bare command can return immediately. The standalone `compile_glb` command reads a raw scene.

### Start from a saved project

For a fresh workspace, the host can make a directory of trusted, shareable scene files available to the Rust CLI and MCP server. Leave `AGENTIC3D_LIBRARY` unset to disable this feature. Agents with access to inspect or replace can read those projects. Use a dedicated absolute directory and keep unrelated JSON and secrets elsewhere.

```sh
agent=native-agent/target/release/agentic3d
export AGENTIC3D_LIBRARY="$(mktemp -d)"
export AGENTIC3D_HOME="$(mktemp -d)"
cp examples/assembly.json "$AGENTIC3D_LIBRARY/Assembly.json"
"$agent" inspect '{"library":true}'
project=$("$agent" inspect '{"library":"Assembly","select":["/materials/shell/color"]}')
digest=$(printf '%s' "$project" | jq -er .sha256)
jq -n --arg sha "$digest" '{
  base:1,label:"Blue shell",select:["/materials/shell/color"],
  scene:{library:"Assembly",sha256:$sha,changes:{materials:{shell:{color:"#496588"}}}}
}' | "$agent" replace -
```

The example uses jq to pass data between CLI calls. MCP clients send the same arguments directly. Listing returns up to 24 sorted IDs and an optional `nextOffset` for the next request’s `offset`. IDs follow scene naming rules, start with a letter, and use up to 64 ASCII letters, digits, underscores or hyphens. Only regular top-level `ID.json` files are candidates. Reading checks the 32 MB limit and scene support. Listing alone does not validate contents.

Use `find` to search or `select:[]` for metadata. Supply the returned SHA-256 to reject a changed source, including whitespace changes. Omitting it imports the current file. Optional `changes` uses edit semantics. Normal revision conflicts, validation and delivery checks still apply. The new revision stores the scene independently. Use edit for later changes in that workspace. [See measured costs](../benchmarks/cost/README.md#saved-project-import).

### Limit the tools for a session

Pass `mcp` and a list of available tool names as the client’s server arguments. For example, a client revising a saved project can use the following commands to preview the listing and then start the server.

```sh
agent=native-agent/target/release/agentic3d
"$agent" help inspect edit export_glb restore
"$agent" mcp inspect edit export_glb restore
```

Only listed tools can be called in that session. Include `replace` for importing projects, `render` for images and `replay_game` for recorded inputs. Unknown names fail at startup. Omitting all names exposes the full catalog. Restart with a different list to change scope. This controls tool availability within the server process. It provides no filesystem isolation.

### Load argument details on demand

Use `--compact` immediately after `mcp` or `help` to keep the tool names, top-level arguments, scalar choices, defaults and required fields. Nested properties, argument descriptions and validation limits are omitted from the listing. The same server handlers validate calls. Clients that depend on complete local schemas should use the default listing.

```sh
"$agent" help --compact
"$agent" describe '{"tool":"render","argument":"ground"}'
"$agent" mcp --compact inspect edit render export_glb restore
```

Compact MCP sessions include `describe`. Give it a tool name to recover the complete definition or add an argument name for just that field. Scope restrictions also apply to lookups. Omit the tool list to keep all tools available. [Measured costs](../benchmarks/cost/README.md#tool-listing-plus-revision) include the additional lookups.

### Save and deliver in one call

Use `deliver` on `edit`, `replace` or `restore` to save one revision and generate a complete review package. In the initial lamp project, first inspect the stem and use the returned revision as the base.

```sh
"$agent" inspect '{"find":"stem"}'
"$agent" edit '{"base":1,"label":"Teal stem","changes":{"parts":{"stem":{"material":{"copyAs":"lagoon","color":"#127c83"}}}},"deliver":{"width":320,"height":240,"samples":4,"sampler":"progressive","denoise":"guided"}}'
```

The receipt gives the revision, render ID, manifest path and filenames beside it. The folder already contains `scene.json`, `render.png` and `model.glb`. Add `select` to get fields from the saved scene. Omit it for a compact receipt. The PNG stays on disk. For a scene delivery, `"inline":false` is equivalent to omitting the field and preserves preview reuse. Only a standalone render can request an inline image.

Pass an empty object for render defaults. The same render options apply for label, dimensions, samples, sampleSeed, backend, toneMapping, sampler, adaptive, denoise, product and either time or replay. By default the GLB represents the displayed pose. Use [motion delivery](#deliver-an-animated-model-and-a-still) to export the full authored clip. Animation and replay inputs stay editable in the project. Use a separate render for temporary scene changes, exposure studies or grounding.

File generation precedes the database write lock. The new revision and gallery link commit together. A stale base, invalid render or failed write leaves history unchanged. Competing saves can spend CPU rendering before a conflict is detected. A process killed before commit can leave unlisted files in the renders directory. Scoped MCP sessions exposing these write tools also permit their delivery option.

### Recover a bundle or reuse its settings

A successful delivery saves the normalized output settings with the revision. Run `history` and look for `renderSettings:true`. The following examples rebuild revision 3 without adding a revision, then reuse its settings while editing draft 4. The second example changes the PNG pose while retaining the saved GLB frame rate.

```sh
"$agent" render '{"revision":3,"settingsFrom":3}'
"$agent" edit '{"base":4,"label":"Retake","changes":{"name":"Retake"},"deliver":{"settingsFrom":3,"time":0.25}}'
```

`settingsFrom` chooses the output options. The scene and camera come from `revision` for render or the edited project for delivery. Supplied options replace matching fields. Each save stores a complete request so deleting prior render directories is safe for regeneration. Existing gallery comparisons still need their original PNGs. A project saved before this feature, a plain save or a temporary render alone has no reusable settings. A missing request returns an error. Reproduction depends on the renderer, version and hardware.

### Compare saved scenes

Use `inspect` with `compareTo` for an earlier revision. This reads the saved sources without exporting or rendering. The response omits the full scene. You can still combine `find` and `select` with the comparison.

```sh
"$agent" inspect '{"revision":4,"compareTo":3}'
"$agent" renders '{"revision":4,"compareTo":3,"layout":"both","detailSamples":16}'
```

Both calls return `sceneDiff`. When `complete` is true, `fields` maps JSON pointers to pairs of old and new scalar values. For newly linked materials and procedural shapes, `newDefinitions` records the part, reference field, old and new IDs and relative field differences from the old definition. This compares the two snapshots and cannot establish which commands produced them. An empty complete report means the saved scene values match. `added` and `removed` list JSON pointers to whole object entries, without serializing their contents. Inspect a pointer on the appropriate revision with `select` to see its value or digest. Changes in array length, incompatible value structures or changes exceeding the report limits set `complete` to false and omit scalar detail. When present, `changedRoots` lists every changed top-level JSON pointer, including added and removed keys. For example, `["/animation","/parts"]` narrows the next inspection to those two sections. Use `select` on both revisions to investigate. The entire list is omitted above 16 changed keys or if a changed key exceeds 80 UTF-8 bytes.

The comparison supports up to eight new links and eight scalar changes per definition. It counts scalar values, reference changes, additions and removals together. Up to eight such changes use the original limits. For nine to 32 changes the entire compact JSON `sceneDiff` must fit in 1,024 bytes, including escaped keys, values and definition metadata. The limit for write receipts stays at eight changes. Scalar size limits match `verifiedChanges`.

### Repair a draft without undoing approved edits

From the studio directory with the native release built and SDK dependencies installed, run `node --import tsx tools/native-restore-parity.mjs`. It uses a temporary project to test selective repair, stale writes, a competing save, preview isolation and undo across the CLI, MCP and SDK. To check the same restored revision in Chrome and the desktop app, first run `npm run build` and `node tools/desktop.mjs`, then append `--viewers` to the test command. This requires local Chrome and hardware WebGL for the desktop check.

Rust and the SDK accept two optional pointer lists on `restore`. Use at most one. Omitting both still restores a whole revision. Each successful restore appends one revision, leaving both inputs in history.

Suppose revision 3 is a draft of revision 2. Start with the native comparison, then choose one of the following repairs.

```sh
"$agent" inspect '{"compareTo":2,"revision":3}'
# Restore just the mistaken fields from revision 2 into revision 3.
"$agent" restore '{"base":3,"revision":2,"label":"Repair","only":["/materials/brass/roughness","/parts/cap/position/2","/camera/span"],"select":[],"deliver":{"width":320,"height":240,"samples":4}}'
```

Alternatively, start from revision 2 and keep just the approved fields from revision 3. This also works if the cap was deleted in the draft.

```sh
"$agent" restore '{"base":3,"revision":2,"label":"Keep approvals","keep":["/parts/payload/material","/materials/enamel","/animation/tracks/0/keys/1/value/0"],"select":[],"deliver":{"width":320,"height":240,"samples":4}}'
```

Use 1–32 unique JSON pointers. A pointer cannot contain another selected path as an ancestor. The source value and destination parent must exist. An object key can be added, while an array index must already exist. Include any new dependencies explicitly, such as the material definition above. Version and generator are read-only. The engine validates the combined scene before saving. If an entire part is missing, you can pass the relevant paths from `sceneDiff.removed` directly to `only`. Check that their parents still exist first. Use `inspect` with `compareTo` after repair to verify the result.

### Compare saved stills

When two revisions have still bundles, use the earlier revision as `compareTo`. Omit `revision` to use the current one. The two deliveries must use the same render request apart from their labels. For example, after the [two-step pendant revision](../benchmarks/catalog/README.md#two-deliveries-with-visual-review), run

```sh
"$agent" renders '{"revision":4,"compareTo":3}'
"$agent" renders '{"revision":4,"compareTo":3,"detailSamples":16}'
```

The first command verifies both saved PNGs against their manifests, counts changed pixels across the frame and finds the 16 × 16 tile with the greatest sum of absolute channel differences. It returns a 64 × 64 crop around that tile, clamped at the borders. Coordinates start at the upper left. The earlier revision is on the left. The default `layout:"detail"` returns a zero count without an image for identical pixels. Use `layout:"full"` for the full frames scaled to fit 256 pixels per side or `layout:"both"` for the full frames above the comparison. Identical frames use a central crop in the combined layout. Full-only mode excludes `detailSamples`. No rays are traced by default.

`detailSamples` (1–128) retraces the same region at 256 × 256 per side from the saved scenes with CPU split sampling and guided denoising. This retains the sample seed and tone mapping. The reported count always describes the original saved pixels. Both modes write a comparison PNG to exports without creating revisions or adding gallery entries. MCP includes the image unless `inline:false`. Omit `includeScene` for comparisons.

Camera movement, reflections, noisy highlights and widespread edits can move the strongest tile away from the edited object. Inspect the full shots for context and check scene receipts for the exact change. See the [comparison images](../benchmarks/denoise/README.md#reviewing-local-changes).

### Check a low-sample preview

For quick CPU previews, set `sampler` to `progressive` and `denoise` to `guided`. Both options work with render and deliver. Keep the same seed when comparing finishes.

```sh
"$agent" render '{"width":320,"height":240,"samples":4,"sampleSeed":1,"sampler":"progressive","denoise":"guided"}'
```

The guided and robust filters use a wider third pass at 2–16 samples for noisy diffuse areas. The pass skips material boundaries and checks depth and normals before blending. Fine roughness and bump variations smaller than one pixel can share surface guides at every sample count, including for adaptive edge detection. Pigment variations retain color-only filtering. The default remains unfiltered. Verify fine engraving, stones and sharp reflections with more samples and denoising off before approving a final image. See the [paired renders](../benchmarks/denoise/README.md#low-sample-previews).

### Index all commands

Run `agentic3d help --index` for a short CLI signature list. A trailing `!` marks required arguments and `|` groups alternatives. Call commands directly.

```sh
"$agent" help --index
"$agent" describe '{"tool":"edit","argument":"changes"}'
"$agent" inspect '{"select":["/materials"]}'
```

With `agentic3d mcp --index`, the client sees two tools. Use `describe` as above and send `invoke` a payload such as `{"tool":"inspect","args":{"select":["/materials"]}}`. Omit `args` for an empty object. Responses, including inline images, match direct calls.

**Permissions** apply to the entire `invoke` tool. Use an explicit server scope such as `mcp --index inspect history` to restrict operations. Keep the default or compact mode when client permissions, auditing or validation depend on separate tool names. The server rejects direct calls and out-of-scope operations in indexed MCP sessions. CLI help filters only the displayed commands.

Use version 1 assemblies with empty parameters, named box, cylinder, cone, sphere and mesh parts, parent transforms and simple matte, metal or glass materials. The [lamp](../examples/assembly.json) exercises three primitive types. Coordinates are in millimetres. The output uses glTF metres and Y up. Camera and lights are validated and excluded from the GLB. Limit source to 32 MB.

## Export a playable game through MCP

Build the headless exporter and its matching WebAssembly player. Set the host environment variable before launching the CLI or MCP server. Use an absolute path to a trusted build. The HTML runs that code when opened.

```sh
rustup target add wasm32-unknown-unknown
cargo build --locked --manifest-path native-agent/Cargo.toml --features web-export
cargo build --locked --manifest-path native-agent/Cargo.toml --release --target wasm32-unknown-unknown --example web_player
export AGENTIC3D_WEB_PLAYER="$PWD/native-agent/target/wasm32-unknown-unknown/release/examples/web_player.wasm"
jq --slurpfile scene examples/orchard.json \
  '{scene:$scene[0], winningInputs:.inputs}' examples/replays/orchard.json |
  native-agent/target/debug/agentic3d export_game -
```

The `web-export` feature needs no window system. The `desktop` and `gpu` builds include it. Tool discovery lists `export_game` only when the host sets the player path. The tool accepts exactly one inline `scene` or saved `revision` and optional temporary `changes` as in `replay_game`. Player and output paths stay under host control.

The tool writes offline HTML and a PNG under a fresh directory in `AGENTIC3D_HOME/exports`. It returns `asset`, `png`, HTML byte count and SHA-256, frame status, tick count and score, plus the revision when used. MCP includes the CPU-rendered PNG inline by default. Set `inline:false` to receive paths only. [WebGPU playback](../docs/DESKTOP.md#offline-rust-games-in-the-browser) can differ in shading and antialiasing. With no recording it previews tick zero. With `winningInputs` it requires a win in native Rust before writing anything and previews the winning frame. Play always starts at tick zero. Winning exports include the exact playable scene and recording as separate scene.json and replay.json files. The receipt gives their paths in `project` and `replay`. This check covers the supplied path through the game. The [browser parity tests](../tools/web-player-parity.mjs) separately compare the exported game with native results.

### Save a playable revision

With the player configured above, pass `deliver.winningInputs` to replace, edit or restore. This is a separate delivery mode. The only companion field inside deliver is optional `retime`. The Rust host tests the recording against the resulting scene, writes the package and conditionally saves the revision. A loss, invalid input or export error leaves history unchanged. A failed commit triggers file cleanup. A process interrupted before commit can leave an unlisted directory. Scoped sessions with write tools can use this option whenever the host enables the player.

For follow-up edits, use `"deliver":{"winningInputs":"base","retime":"turn"}` to start from the last verified controls on the exact base revision. Omit `retime` to check that the route still works. The receipt identifies the source as `inputsRevision`. Rust saves the winning controls after any correction in the same SQLite transaction as the scene. Moving or deleting exported files has no effect. A revision saved without game delivery, including an ordinary restore, has no recording. Supply an explicit array for those revisions and older projects. Use the same shortcut with a numbered revision in read-only commands. For example, after a game delivery saved revision 3, run

To resume an unfamiliar project after later drafts, run `agentic3d history '{"winsOnly":true,"limit":1}'`. History marks recorded wins with `verifiedWin:true` and applies the filter before the limit. An empty list means there are no saved controls. For example, if revision 3 holds the last win and revision 5 is the current draft, this command preserves the draft and starts its timing search from revision 3.

```sh
agentic3d edit '{"base":5,"label":"Move coral","changes":{"instances":{"coral":{"position":[-8,0,0]}}},"deliver":{"winningInputs":{"revision":3},"retime":"nearest"}}'
```

The reference supplies controls only. Rust checks them against the edited scene and records the source in `inputsRevision`. A missing recording or failed win leaves the draft current. See the [handoff benchmark](../benchmarks/handoff/README.md).

```sh
agentic3d replay_game '{"revision":3,"inputs":"base"}'
agentic3d export_game '{"revision":3,"winningInputs":"base"}'
```

`time_action` accepts the same `inputs` value as `replay_game`. Each operation reads controls from the requested revision even if newer saves exist. Temporary changes can make the route lose. An inline scene has no revision and needs an explicit array. See the [recovery test](../benchmarks/rematch/README.md#reopening-a-project).

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/debug/agentic3d
jq --slurpfile scene examples/orchard.json \
  '{base:1,label:"Orchard",scene:$scene[0],deliver:{winningInputs:.inputs}}' \
  examples/replays/orchard.json | "$agent" replace - > "$AGENTIC3D_HOME/game.json"
jq '{revision,asset,png,frame}' "$AGENTIC3D_HOME/game.json"
jq -n --slurpfile scene "$(jq -r .project "$AGENTIC3D_HOME/game.json")" \
  --slurpfile replay "$(jq -r .replay "$AGENTIC3D_HOME/game.json")" \
  '{scene:$scene[0], inputs:$replay[0].inputs}' | "$agent" replay_game -
```

The receipt points to the playable HTML, winning PNG, editable project and replay. Only paths and metadata are sent through MCP. See [the comparison with separate calls](../benchmarks/cost/README.md#playable-game-revisions).

### Recover a winning recording after an edit

Moving the second ring up in Glide Relay invalidates the original recording. Supply those original inputs and a `retime` range to search the edited scene before saving. This example uses the player configured above.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq '{base:1,label:"Relay",scene:.,select:[]}' examples/glide-relay.json | "$agent" replace -
jq '{base:2,label:"Higher gate",changes:{parts:{second:{position:[32,23,0]}}},
     deliver:{winningInputs:.inputs,retime:{press:2,hold:8,from:330,through:470}}}' \
  examples/replays/glide-relay.json | "$agent" edit -
```

The winning window spans ticks 330–371. The host selects tick 350, independently replays the corrected controls and exports the 560-tick recording beside the game. The winning frame is tick 483. Read `timing.selected`, `timing.shared` and `timing.tested` in the receipt. [Fresh agent trials](../benchmarks/recovery/README.md) test this workflow.

Use the same pair of fields at the top level of `export_game` for a temporary variant. The solver changes one action press. It preserves directional controls and all other presses. Tick numbers and press indices start at one. Hold defaults to one tick. The search tests up to 256 possible start ticks and uses the earliest widest common winning interval, rounding its midpoint down. The same substeps, backends, payloads and computation limits apply as in `time_action`. Delivery always requires a win, so rule targets are unsupported. If no timing works, the command fails before writing. Use `time_action` for detailed diagnosis.

### Find the nearest winning press automatically

If the affected press and range are unknown, pass `retime:"nearest"` with the original `winningInputs`. This example moves the coral gate in Prism Lock using the release executable and WebAssembly player from the game setup above.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq '{base:1,label:"Lock",scene:.,select:[]}' examples/prism-lock.json | "$agent" replace -
"$agent" inspect '{"find":"coral"}'
jq '{base:2,label:"Move gate",changes:{instances:{coral:{position:[-12,0,0]}}},
     deliver:{winningInputs:.inputs,retime:"nearest"}}' examples/replays/prism-lock.json | "$agent" edit -
```

The receipt reports press 1 moving from tick 121 to 135, a shift of +14 ticks. The game ends at tick 422 while the recording keeps all 468 ticks. See [independent replay checks](../benchmarks/recovery/README.md#unknown-press-and-range).

The Rust solver first tests the original recording. A win returns `timing.shift` and `timing.tested` both zero. Otherwise it tries one existing press at a time in increasing absolute displacement. Ties favor the earliest press index, then the earlier start. A candidate must reach its new press before or on the winning tick. Held actions crossing direction changes count as one press. The solver preserves directional inputs, durations, order, at least one released tick between presses and total recording length.

`timing.tested` counts shifted candidates. Search stops at 256 candidates, 240,000 replay ticks or 100 million body-pair substeps, whichever comes first. Budget exhaustion leaves the revision unchanged. Try a specific press and range to narrow the search. This mode uses the actual scene settings. Use explicit ranges for substep and mass comparisons. It cannot insert or delete presses or change several at once.

### Recover a turn after moving an obstacle

Pass `retime:"turn"` to `export_game` or inside `deliver`. The search moves one boundary between adjacent runs of constant directional input. It preserves their order, leaves at least one tick in each run and keeps every button state at its original tick. A change in button state alone does not start a new turn. Budget limits and the original-win shortcut are shared with nearest press recovery. Ties favor the earliest turn, then the earlier start tick.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq '{base:1,label:"Switchline",scene:.,select:[]}' examples/switchline.json | "$agent" replace -
jq '{base:2,label:"Shift beam",changes:{parts:{hazard1:{position:[0,-0.5,4]}}},
     deliver:{winningInputs:.inputs,retime:"turn"}}' examples/replays/switchline.json | "$agent" edit -
```

With the WebAssembly player configured, the receipt reports `timing.turn` 1, `original` 86, `selected` 70 and `shift` −16. The five runs now last 69, 106, 90, 90 and 60 ticks. The corrected recording wins at tick 410. See the [agent comparison](../benchmarks/recovery/README.md#steering-around-a-moved-beam).

## Simulate without Node

Run `simulate` through CLI or MCP against a saved revision. This [tray example](../examples/native-tray.json) uses jq to pass the final pose to the renderer and GLB exporter. The marble first touches the tray at tick 12 and reaches the stop at tick 53.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
printf '{"base":1,"label":"Tray","scene":%s,"select":[]}' "$(cat examples/native-tray.json)" | "$agent" replace -
"$agent" simulate '{"steps":53,"stride":10}' > "$AGENTIC3D_HOME/report.json"
jq '.contactSpans' "$AGENTIC3D_HOME/report.json"
jq '{revision,changes,width:800,height:450,samples:256,denoise:true}' "$AGENTIC3D_HOME/report.json" | "$agent" render -
jq '{revision,changes}' "$AGENTIC3D_HOME/report.json" | "$agent" export_glb -
```

For a playable [1.5-second collision clip](tray.glb), run the following command in the same workspace.

```sh
"$agent" export_glb '{"revision":2,"motion":{"steps":180}}'
```

The exporter records the initial pose and every solver substep, giving 361 samples per moving channel here. The player interpolates translations and rotations between samples. The GLB carries baked transforms only. Keep the project to rerun physics or inspect contacts. Use 1–10,000 steps within the simulation work limit and one million total channel samples. Omit `fps` and `time` when setting `motion.steps`. The [playback check](../tools/native-physics-parity.mjs) loads the distributed clip and compares every sample with a simulation at 240 Hz.

![Marble meeting the stop at tick 53](tray.png)

Use an assembly with `physics.backend` set to `"native"`. Key `physics.bodies` by root box, sphere or cylinder IDs. Set `type` to `"fixed"`, `"dynamic"` or `"kinematic"` for a [walker](#walk-and-search-for-a-jump) or [moving platform](#ride-a-moving-platform).

Dynamic spheres, boxes and cylinders default to continuous collision detection (CCD). The solver tests translating and rotating pairs, including brief overlaps between clear endpoint poses. Set `physics.contactTiming` to `"entry"` for first-entry impact timing and slip transitions. The following command tries this on the saved tray without modifying history.

```sh
jq '{revision:2,steps:90,stride:10,changes:{physics:(.physics | .contactTiming="entry" | .bodies.marble.ccd=true)}}' examples/native-tray.json |
  "$agent" simulate - | jq '{contactSpans,diagnostics}'
```

- Set `ccd:false` on every moving body for discrete stepping. A pair still uses CCD if either body enables it. Discrete steps can miss fast collisions. Rotational sweeps use bounded numerical searches. Very short departures from an initial contact can fall between probes, and a failed search returns an error. For indexed surfaces see [triangle contacts](#collide-with-a-triangle-surface). Use the full host for joints, compounds, cloth and Rapier.
- `diagnostics.substeps` counts actual integration intervals including adaptive subdivisions. `sphereSplits`, `cylinderSplits` and `boxSplits` count extra sweep cuts. Pairs containing a sphere count as sphere cuts, followed by cylinder pairs and then box pairs. The exporter records every accepted endpoint. Simulations requiring over 512 intervals per authored substep fail explicitly. Reduce `dt` or increase `substeps` in that case.
- Default gravity is [0, 0, -9810] mm/s². Set `dt` in seconds (default 1/120, range 0.001 to 1/30) and `substeps` from 1 to 8 (default 1). Dynamic mass defaults to 1 kg. Initial linear and angular velocities use mm/s and rad/s.
- Supply `steps` from 1 to 10,000. Optional `stride` defaults to the step count. Frames include the initial and final poses. Inclusive `contactSpans` cover every tick even between frames. Orientations use XYZW quaternions.
- Use `revision` to pin the input or omit it for the latest revision. Simulation leaves history unchanged. Returned `changes` sets the final transforms and removes physics for a static snapshot. Reapply any temporary input overrides alongside these changes. If a final position exceeds the scene bounds, `changes` is null.
- Limits include 256 bodies, 10,000 body-frame samples and 20 million for bodies² × actual integration intervals.

### Apply scheduled forces

Each item in `physics.forces` names a dynamic `target`, inclusive `start` and `end` ticks starting at 1, and a `newtons` vector. Set `space` to `local` to turn the vector with the body. The default is `world`. An optional `at` specifies either a `local` offset from the centre of mass or a `world` position in mm. The solver samples the pose at the start of each tick and holds the resulting force and torque through every subdivision. Up to 4,096 scheduled forces may overlap.

For the saved tray, this example starts the marble at rest, pushes it for six ticks and restricts spin to the world Y axis. Set `rotationAxis` to `x`, `y`, `z` or `locked`, or omit it for unrestricted rotation. A lock still permits translation.

```sh
jq '{revision:2,changes:{physics:(.physics |
    .bodies.marble += {velocity:[0,0,0],rotationAxis:"y",ccd:true} |
    .forces=[{target:"marble",start:1,end:6,newtons:[0.04,0,0],at:{local:[0,0,2]}}])}}' \
    examples/native-tray.json > "$AGENTIC3D_HOME/push.json"
jq '. + {steps:90,stride:6}' "$AGENTIC3D_HOME/push.json" | "$agent" simulate - | jq '.contactSpans'
jq '. + {motion:{steps:90}}' "$AGENTIC3D_HOME/push.json" | "$agent" export_glb -
```

### Apply impulses

Use `physics.impulses` for instantaneous momentum changes. Each entry specifies a one-based `step`, a dynamic `target`, a world `vector` in kg mm/s and optionally an application point `at` with the same conventions as forces. Up to 4,096 impulses run once each, in authoring order within each tick, before the tick's force schedule. The solver transfers pushes through existing inelastic face contacts before moving the bodies.

```sh
jq '{revision:2,steps:20,stride:1,changes:{physics:(.physics |
    .bodies.marble.velocity=[0,0,0] |
    .impulses=[{target:"marble",step:2,vector:[2,0,0],at:{local:[0,1,0]}}])}}' \
    examples/native-tray.json | "$agent" simulate - | jq '.frames[2].motion.marble'
```

## Play in a native window

The optional [desktop build](../docs/DESKTOP.md#native-rust-player) runs the same Rust session interactively with keyboard controls, a software 3D viewport and recording playback. Default CLI and MCP builds omit window dependencies.

## Replay a game without Node

Use `replay_game` through CLI or MCP with input runs and either an inline scene or a saved revision. Inline replay reads no project history and writes no files. For example, run this from the repository root after building the release executable.

```sh
jq --slurpfile replay examples/replays/cargo-push.json \
  '{scene:., inputs:$replay[0].inputs}' examples/cargo-push.json |
  native-agent/target/release/agentic3d replay_game -
```

The tug first contacts the crate at tick 29. At tick 165 the crate touches the dock, scores one point and wins. The result contains `status`, `ticks`, `score`, the last 128 `events` and final body positions in `centersMm`. Setting the recording's x axis to zero leaves the game playing after all 240 ticks.

The standalone player accepts native rigid assemblies with a dynamic or walking player. Animated platforms can [carry walkers](#ride-a-moving-platform) or [drive rigid bodies](#drive-a-rigid-body). It accepts `mode`, `player`, `instructions`, `goal`, `entities`, `rules`, `follow` and `invisibleMeshes`. It also accepts the SDK lighting hints `default` and `studio`. Both use the native viewport lighting. Each dynamic entity can have a directional controller. Every controller receives the same input. Use 1–10,000 ticks total and 1–600 per input run. An optional boolean `action` triggers on a new press. Contact rules fire when a pair first touches, and timer rules fire on multiples of their period.

[Switchline](../examples/switchline.json) uses `rayTransit` for its gates. Give the rule a solid sphere body as `target`. The query accepts a static box, sphere or cylinder visual and a local axis, or a fixed world origin, nonzero direction and positive maxDistance in millimeters. For example, `{"type":"rayTransit","query":{"part":"gate0","axis":"y"},"target":"orb"}` checks the finite center line including its ends. The solver checks linear travel between successive interval poses, including complete crossings. Starting in contact does not count as entry. Each rule can fire once per tick. Hiding a visual disables its beam on the next tick. Use the full host for moving sources, other target shapes and query filters. A rounded box visual may use an explicit box collider with sharp corners.

Rules support `once`, `minScore` and `touching`, with score, finish, reset, enable, collisions, impulse and timed force actions. Rules execute in order. A finish ends play immediately. Otherwise the goal is checked after all rules in the tick. Impulses from rules affect subsequent motion. The player enforces the simulation work limit and a million executed actions. Unsupported fields are rejected. Use the full host for probes and other actions.

### Drive a vehicle

[Canal Sprint](../examples/canal-sprint.json) has a dynamic chassis with four suspension mounts. Replace both occurrences of `cargo-push` in the replay command above with `canal-sprint`. The winning recording scores twice and finishes at tick 263.

The player maps horizontal input to steering, vertical input to throttle and held action to braking. Set `vehicle` on a solid dynamic body. Define 1–16 wheels with local `mount` coordinates in mm and optional `steer`, `driven` and `visual`. A visual must be a unique unanimated child at the unloaded axle, one rest length below its mount. Attached geometry follows suspension, steering and roll. Each substep casts along local negative Z against enabled, layer-compatible solid colliders. The solver combines wheel reactions with existing loads. Read `vehicles[body].wheels` in the replay report for ground, compression, steering, roll and forces.

After a release build, run `node --import tsx tools/native-vehicle-parity.mjs` for eight comparisons against the SDK. Node runs the comparison harness. The Rust replay command runs with an empty executable search path.

Run `node --import tsx tools/native-vehicle-parity.mjs --solara` to test the detailed [Solara coupe](../examples/solara.ts). The same controls take the coupe through both gates at tick 264. The check also compares the world transforms of both loft panels and each wheel and rim. To export a playable copy, use the [browser player build](#save-a-playable-revision) and set `AGENTIC3D_WEB_PLAYER` as described above. The SDK constructs the initial fixture once. Its saved JSON and exported HTML run independently.

```sh
node --import tsx --input-type=module -e 'import {solara} from "./examples/solara.ts"; console.log(JSON.stringify(solara()))' |
  jq --slurpfile tape examples/replays/canal-sprint.json '{scene:.,winningInputs:$tape[0].inputs}' |
  native-agent/target/release/agentic3d export_game -
```

### Measure impacts and trigger game rules

Use `impactLog` in `simulate` or `trace.impactLog` in `replay_game`. It records solved impulses even between sampled poses. Set `pair` to two distinct body names in either order. Use inclusive `minClosingMmS`, `maxClosingMmS`, `minNormalImpulseKgMmS` and `maxNormalImpulseKgMmS` bounds. Pages have their own `offset` and `limit` (1–1000, default 100), with `total` and `nextOffset` in the response.

The same bounds work in an [impact rule](../docs/SANDBOX.md#impact-rules). The first qualifying response per rule per tick determines eligibility. The trace retains that impact with the rule decision even if the log page excludes it. At least one of the two bodies must be dynamic.

This example stops when the second pad scores and keeps only high-speed hits in the log.

```sh
jq --slurpfile scene examples/tempo.json \
  '. + {scene:$scene[0],trace:{stride:250,impactLog:{minClosingMmS:45},stop:{kind:"rule",index:1}}}' \
  examples/replays/tempo.json | native-agent/target/release/agentic3d replay_game - |
  jq '{breakpoint,impactLog}'
```

The breakpoint contains the amber hit at tick 391 (about 23.58 mm/s). The filtered log contains only the earlier mint hit. Each response reports the impulse on the first listed body, including friction, the sum of compressive normal loads, their weighted contact center, and the greatest incoming normal speed among loaded points. Times refer to solver intervals. Subdivision zero indicates momentum transferred through existing face contacts before motion. Resting support may generate positive impulses too. Use a positive minimum closing speed to exclude stationary loads.

### Change collision layers during play

A rigid body belongs to one named `layer` (default `default`). Use up to 16 layer names across the expanded assembly. Omit `collidesWith` on a body to allow every layer or use an empty list to ignore all physical contacts. Both bodies must allow each other. This also applies to simulation and baked physics motion.

A game action like `{"type":"collisions","target":"pearl","collidesWith":["default","foam"]}` changes which layers the body accepts starting with the next physics step. Omitting the list in an action restores the body's authored filter. The body keeps moving and stays visible. Game reports include active `collisionOverrides`. Each watched body with an override has a `collidesWith` list in its trace sample.

Try the [Prism Lock](../examples/prism-lock.json) recording from the repository root. It changes the filter at ticks 121 and 347 and restores it at the finish on tick 422. Remove `stop` to follow both switches.

```sh
jq --slurpfile scene examples/prism-lock.json \
  '. + {scene:$scene[0],trace:{watch:["pearl","coral_lamp","foam_lamp"],stop:{kind:"event",type:"collisions",entity:"pearl"}}}' \
  examples/replays/prism-lock.json | native-agent/target/release/agentic3d replay_game -
```

### Save a game and replay a revision

Use `replace` for a complete scene, then pass its explicit `revision` instead of `scene` to `replay_game`. This works with both normal reports and traces. The revision stays fixed across later edits. A response from a saved game includes that revision number. Supplying both sources or neither is an error.

Run the following from the repository root with a release build. It uses a temporary project.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq '{base:1,label:.name,scene:.,select:[]}' examples/lantern-run.json | "$agent" replace -
jq '. + {revision:2}' examples/replays/lantern-run.json | "$agent" replay_game -
jq '. + {revision:2,changes:{instances:{lamp0:{position:[-115,-25,0]}}}}' \
  examples/replays/lantern-run.json | "$agent" replay_game -
"$agent" edit '{"base":2,"label":"Move lamp","changes":{"instances":{"lamp0":{"position":[-115,-25,0]}}},"select":[]}'
"$agent" restore '{"base":3,"revision":2,"label":"Undo","select":[]}'
```

The original scores four. The temporary change scores three and leaves revision 2 untouched. Saving creates revision 3 and restoring appends revision 4. Temporary `changes` work with either replay source. The same patch format powers previews and edits. Replace the entire `game` object or a named prefab definition. Patch individual instance fields. Set a game, named instance or named prefab to null to remove it. Missing references and invalid gameplay settings fail before commit.

### Capture a played frame

Use the same saved revision and input runs to inspect the world, trace a PNG or export a static GLB. For example, inspect the first pickup in Lantern Run after the camera has moved.

```sh
frame=$(jq '{revision:2,replay:{inputs,tick:165}}' examples/replays/lantern-run.json)
echo "$frame" | jq '. + {select:["/parts/pearl/position","/camera"]}' | "$agent" sample -
echo "$frame" | jq '. + {width:720,height:400,samples:32,denoise:true,sampler:"progressive"}' | "$agent" render -
echo "$frame" | "$agent" export_glb -
```

Tick zero shows the initial state. Omit `tick` to request the end of the recording. A win or loss holds its final pose. The `replay` receipt gives `requestedTick`, actual `tick`, `status` and `score`. Lantern Run wins at 630 even when you request 660. Use `sample` without `select` for the bare, reusable scene. It contains visible parts in world coordinates and the tracked camera. The renderer stores that scene and receipt with the PNG. GLB exports geometry without the shot. These captures omit desktop overlays.

The project keeps the authored scene. Without `replay`, static exports and renders start at the authored pose. Use only one of `replay`, animation time sampling or motion export. A replay already freezes the scene, so omit `freeze`. The separate simulation and motion export commands use explicit physics inputs.

### Find a reliable action tick

Use `time_action` through CLI or MCP to retime one button press while keeping movement and other presses fixed. Give it an inline scene or a revision, with optional temporary changes. The example searches the second thrust in Glide Relay, testing both 1 and 4 physics substeps at the authored 1 kg mass and a 1.02 kg replacement.

```sh
agent=native-agent/target/release/agentic3d
jq --slurpfile scene examples/glide-relay.json \
  '. + {scene:$scene[0],press:2,from:426,through:445,substeps:[4],payloads:[{glider:1.02}]}' \
  examples/replays/glide-relay.json | "$agent" time_action - > timing.json
jq '{shared,selected,levels}' timing.json
jq --slurpfile scene examples/glide-relay.json \
  '.replay + {scene:$scene[0]}' timing.json | "$agent" replay_game -
```

Ticks 426–441 win at the original mass. Only 426–430 also win at the higher mass. The tool selects tick 428. The `replay.inputs` array can also go straight into `export_game.winningInputs`. For a temporary variant pass the same changes again. Search never commits a revision.

- `from` and `through` are inclusive one-based start ticks. `hold` defaults to one tick. Choose a one-based `press` when the recording has multiple presses. With no presses the search inserts one. Conflicting starts overlap another press or leave no intervening release.
- By default each candidate must win at or after the proposed press. Pass a zero-based `rule` to require that rule to fire at or after the press. A hit need not be caused by the press. Compare each level's baseline with the chosen press removed.
- The authored resolution and masses are always tested. Add up to eight `substeps` values in 1–8 and eight `payloads` maps of dynamic body names to positive total mass in kg. Each payload is independent. This command supports the native rigid backend. Use the SDK to compare Rapier.
- The earliest widest common interval wins ties. The selected tick rounds down at a half tick. If there is no common interval, both `selected` and `replay` are null. Success covers the specified tests only.
- Searches allow 256 candidate starts, 10,000 ticks per recording and 240,000 planned replay ticks including baselines and all configurations. The aggregate limit is 100 million body-count squared × substep ticks. Each run also has the usual physics budget.

## Inspect gameplay in one pass

Supply `trace` to `replay_game` for a timeline and sampled world transforms. Omitting it preserves the final outcome report. This example stops after the first contact involving the tug, even though the tug appears as the second participant. Inspect the final sample at tick 29.

```sh
jq --slurpfile replay examples/replays/cargo-push.json \
  '{scene:., inputs:$replay[0].inputs, trace:{
    watch:["tug","crate"], stride:10, stop:{kind:"event",type:"contact",entity:"tug"}
  }}' examples/cargo-push.json |
  native-agent/target/release/agentic3d replay_game -
```

- Watch up to 16 part IDs, including children and expanded prefab parts. The player is the default. Each object includes visibility and a column-major world matrix. Entries 12–14 give XYZ in mm. Samples include tick, score, status and the camera when following a part.
- Use `stride` (default 30) or `sampleTicks` (for example `[10,29,43,90,151,165]`). The trace includes tick zero and the final reached tick, sorts and deduplicates exact requests, and drops observations beyond an early stop. The requested recording may cover at most 4,096 watched poses.
- Stop on an event or use `{"kind":"rule","index":0,"decision":"touching"}` to diagnose a missing contact prerequisite. Rule indices start at zero. Decisions are `fired` (default), `once`, `minScore` and `touching`. A breakpoint identifies the first match. The simulation finishes the tick before sampling.
- The timeline interleaves events with rule decisions. Use `offset` and `limit` (default 256, maximum 2,048) and continue from `nextOffset` by resubmitting the recording. Paging leaves rule counts and breakpoint detection intact. Each call runs independently.

See the [message size benchmark](../benchmarks/cost/README.md#native-replay-observations) for when batching helps.

### Track a player and collect objects

[Lantern Run](../examples/lantern-run.json) places reusable lantern and stripe prefabs. Instance names prefix each local part ID with an underscore separator. A placement transforms root parts, preserves child transforms and can override materials by local ID. The native parser supports simple rigid bodies in prefabs. Joints and springs still require the full host.

Use `game.follow` to move the camera with the player or a named `entity`. The default axes are xy. Set `offset` and `deadZone` half widths in mm, `halfLife` in seconds and optional `bounds.min` and `bounds.max` for the anchor. Tracking runs once per simulation tick. The report includes the translated camera eye, target and span. A reset action on a dynamic body restores the original motion and snaps the camera if tracking that body or its child. Scheduled loads continue. A teleport does not sweep sensors through intervening objects.

Use `invisibleMeshes` for static render exclusions. An `enable` action with a nonphysical part as target toggles that part and its game sensor. Collecting a lantern hides its globe, cap and bead. The report lists hidden IDs when any are hidden. Neither rendering path draws hidden meshes or their shadows.

### Disable and resume a rigid body

Use `{"type":"enable","target":"door","value":false}` to remove a fixed or dynamic body from play. It and its attached visuals disappear after the current tick. Future ticks skip integration, contacts, controller pushes and loads for that body. A spherical sensor watching the disabled actor records an exit on the next tick if it was inside. Scheduled loads keep their original end ticks. A later `enable` with `value:true` restores the current pose, velocity and layer mask, including any resets or layer changes made while disabled. Missed impulses never accumulate. Use `collisions` with an empty list when the object should keep moving and stay visible.

[Moon Orchard](../examples/orchard.json) opens its physical gate on the first pickup at tick 143. Trace the player, the gate and the pickup on both sides of the action.

```sh
jq --slurpfile scene examples/orchard.json \
  '. + {scene:$scene[0],trace:{watch:["moon","door","sun0_core"],sampleTicks:[142,143,144]}}' \
  examples/replays/orchard.json | native-agent/target/release/agentic3d replay_game -
```

### Walk and search for a jump

Use a root sphere, box or cylinder with `type: "kinematic"`, a matching `shape` and a `walk` object. Use downward Z gravity and keep the character solid. In [Beacon Steps](../examples/beacon-steps.json), the player uses the following settings.

```json
{"speed":60,"stepHeight":3.1,"snapDistance":3.1,"maxSlope":34,"jumpSpeed":118}
```

Speeds use mm/s and distances use mm. The default maximum slope is 45 degrees. Automatic steps, ground snapping and jumping default to zero. Set `flight` to `semiImplicit` to replay older recordings. The default is `ballistic`. Horizontal input sets movement direction. A newly pressed action requests one jump on the first substep. A reset restores the spawn pose and clears vertical speed. Read `characters[id]` for ground identity, vertical speed, blocking and step flags.

Find a jump starting with continuous rightward movement and no recorded button presses.

```sh
jq '{scene:.,inputs:[{x:1,y:0,ticks:147}],from:44,through:72,substeps:[1,2,4,8]}' \
  examples/beacon-steps.json | native-agent/target/release/agentic3d time_action - |
  jq '{shared,selected,replay}'
```

Ticks 49–67 win at all four resolutions. The selected press at tick 58 reaches the beacon at tick 117. The [SDK comparison](../tools/native-physics-parity.mjs) checks the complete search result, successful and missed crossings, sensor events and sampled poses.

The standalone controller sweeps against primitive poses at the start of each walking update. Moving characters resolve in body order. Dynamic bodies see the updated character as an immovable obstacle during integration. Use the SDK for animated platform transport and platform pushes.

### Ride and push a crate

In [Harbor Porter](../examples/porter.json), wait for the ferry to arrive, then hold Right to push the coral crate to the mint dock. Use the arrow keys to steer and Space to jump. Run the same scene with the Rust player or inspect the contact from an agent.

```sh
cargo run --locked --release --manifest-path native-agent/Cargo.toml --features gpu -- play examples/porter.json
jq -s '{scene:.[0],inputs:.[1].inputs,trace:{watch:["tug","crate"],stride:10,impactLog:{pair:["crate","tug"],limit:1}}}' \
  examples/porter.json examples/replays/porter.json | native-agent/target/release/agentic3d replay_game - | jq '.impactLog.events[0]'
```

The [recording](../examples/replays/porter.json) rides for 50 ticks. The first push occurs on tick 88 at 50 mm/s and the crate reaches the dock on tick 201. See [motor behavior](../docs/PHYSICS.md#driven-contacts) for the limits of the kinematic approximation.

### Limit walking force

For gradual acceleration, braking and recoil, set `walk.motor` on a kinematic character in the standalone Rust host. Supply both `massKg` and `maxForceN` in the range 0.000001 through 1000000. Keep the rigid body's own mass field unset. Omitting the motor retains the original immediate velocity control.

```sh
jq -s '.[0].physics.bodies.tug.walk.motor={massKg:2,maxForceN:2} |
  {scene:.[0],inputs:.[1].inputs}' examples/porter.json examples/replays/porter.json > /tmp/porter-motor.json
native-agent/target/release/agentic3d replay_game - < /tmp/porter-motor.json |
  jq '{status,ticks,velocity:.characters.tug.motorVelocityMmS}'
```

The 3 kg cargo reaches the dock on tick 207 with this recording. For an offline game, set up [web export](#export-a-playable-game-through-mcp) and pipe `jq '{scene,winningInputs:.inputs}' /tmp/porter-motor.json` to `export_game -`. To examine recoil, request a replay trace with `sampleTicks` including 89, 90 and 91. Each sampled character reports the two horizontal motor velocity components in mm/s, excluding platform transport. The standalone CLI, MCP, desktop and WebAssembly players support this option. The TypeScript SDK walker schema does not yet accept it.

### Drive a rigid body

Animate the position or rotation of a solid root primitive with a kinematic body. Give its collision partner a dynamic body with CCD enabled. The Rust player, simulation command and physics GLB exporter share the same stepping code. Use the [return paddle](../verification/paddle.json) to check the first impact.

```sh
jq '{scene:.,inputs:[{ticks:1,x:0,y:0}],trace:{watch:["pip","gate"],stride:1,impactLog:{limit:5}}}' verification/paddle.json |
  "$agent" replay_game - | jq '{impactLog,final:.samples[-1].objects.pip.matrix[12]}'
```

The paddle travels 10 mm and returns within one tick. Expect one hit at 0.005 seconds and a final marble center at x = 38 mm. See [driven contacts](../docs/PHYSICS.md#driven-contacts) for timing and limitations.

### Ride a moving platform

In [Tide Dial](../examples/tide-dial.json) the deck turns a quarter revolution in 90 ticks. The rider stays upright and jumps toward the gem. Run this from the repository root to check the winning tick (123).

```sh
jq --slurpfile scene examples/tide-dial.json '. + {scene:$scene[0]}' examples/replays/tide-dial.json |
  native-agent/target/release/agentic3d replay_game - | jq '{status,ticks,score}'
```

Give a solid root box, cylinder or sphere a matching kinematic body without `walk`. For an indexed or procedural platform, use [triangle contacts](#move-a-triangle-surface). Animate `parts.ID.position` or `parts.ID.rotation`. Attach decorations as children. The player splits movement at keys and loop boundaries and samples intermediate turns to carry the rider. A replay sample freezes the transforms and removes the tracks.

A platform can translate diagonally and rotate about any axis. A rising flat deck carries the walker sideways for the remaining part of the sweep after landing. For an unobstructed ballistic fall onto a flat lift rising at constant speed, [contact timing](../docs/PHYSICS.md#walking-characters) accounts for gravity and the initial fall speed. The push log measures the upward correction in the landing substep. Later transport counts as riding, so keep substeps fixed when tuning push thresholds. Read the current tick's corrections in `characters[id].pushes`. A blocked correction reports a trapped walker. The standalone player can miss grazing contacts and pushes from a sloped face that translates without rotating. For mixed primitive scenes see [Harbor Porter](#ride-and-push-a-crate).

[The swing gate test](../verification/swing-gate.json) turns 360 degrees in one tick. Looking at the final gate alone would miss the entire collision. The solver samples yaw at most half a degree apart and shortens the intervals further based on obstacle travel and walker size. This approximation can miss grazing contacts. It rejects more than 4,096 rotation samples per obstacle and movement segment.

The cylindrical walker starts 10 mm from the pivot. Contact starts when its center is 3 mm from the gate centerline, accounting for the gate half-width and walker radius. In the rotating frame the walker then slides 3 mm per radian. The offline browser test checks the final distance along the gate against `sqrt(100 - 9) + 3 × (2π - acos(0.3))` within 0.002 mm.

The [tilting platform test](../verification/tilting-platform.mjs) puts an upright cylinder 10 mm from the pivot. At 20 degrees the cylinder's uphill rim is 12 mm from the pivot. The expected center height in millimeters is `1 + 1/cos(20°) + 12 × tan(20°) + 4`, or about 10.43182. The test also raises the pivot by 1 mm while rolling, checks a descending ceiling and verifies that the rider loses support after a half-turn.

### Stop on a push

Use `walkPush` in a rule's `on.type`, a replay's `trace.stop.kind` or a simulation's `stop.kind`. Supply the walker ID as `entity`. The optional `source` selects one animated solid. The optional `minDistanceMm` compares total travel from that source within one tick, including all substeps. An agent can inspect the exact corrections in the rule timeline's `push` field, even if the rule resets the walker.

This replay awards one point and stops at tick 1. The walker travels about 85.62 mm along the arc while its net displacement is only about 25.57 mm.

```sh
jq '
  .game.rules = [{
    on:{type:"walkPush",entity:"pip",source:"gate",minDistanceMm:80},
    actions:[{type:"score",amount:1}]
  }] |
  {scene:.,inputs:[{ticks:3,x:0,y:0}],
   trace:{stride:3,stop:{kind:"walkPush",entity:"pip",source:"gate",minDistanceMm:80}}}
' verification/swing-gate.json | native-agent/target/release/agentic3d replay_game - |
  jq '{breakpoint,timeline}'
```

### Move a triangle surface

Give a solid root part the settings `{"type":"kinematic","shape":"box","contactSurface":"mesh"}` and animate its position or rotation. The Rust player builds the triangle tree in local coordinates once. Each sweep tests only candidate triangles at the current pose. Walkers follow the actual surface, including cutouts and ramps. Sensors still use the box. The mesh must keep its shape throughout the animation.

The [turning bridge](../verification/turning-bridge.mjs) carries the rider from `[-50,0,5]` to `[0,-50,5]` over 60 ticks while keeping triangle 0 underfoot. Run this from the repository root. Change the starting position to `[1,0,13]` to fall through the opening and lose at tick 19.

```sh
jq '
  .parts.pip.position = [-50,0,5] |
  .physics.bodies.deck.type = "kinematic" |
  .animation = {duration:1,loop:false,tracks:[{
    target:"parts.deck.rotation",
    keys:[{time:0,value:[0,0,0]},{time:1,value:[0,0,90]}]
  }]} |
  {scene:.,inputs:[{x:0,y:0,ticks:60}]}
' examples/skywell.json | native-agent/target/release/agentic3d replay_game - |
  jq '{status,ticks,position:.centersMm.pip,walker:.characters.pip}'
```

**Compatibility** — Rust-generated boxes now use the SDK's face order (+X, −X, +Y, −Y, +Z, −Z) and diagonals. Review existing native triangle filters on box primitives. The top face now uses IDs 8 and 9, previously 10 and 11. Indexed meshes retain their original triangle IDs.

### Collide with a triangle surface

Set `contactSurface` to `"mesh"` on a fixed or animated kinematic body. Its collision settings use `shape: "box"` and the root part supplies the geometry. Dynamic spheres, boxes and cylinders collide with the triangles. A free rigid body cannot itself use a mesh collider.

The [bridge probe](../verification/mesh-catch.mjs) reuses Skywell's indexed deck. From the repository root, drop a sphere onto its ramp and inspect the first impact.

```sh
node --input-type=module -e '
  import { meshCatch } from "./verification/mesh-catch.mjs"
  console.log(JSON.stringify({scene:meshCatch(-32), inputs:[{ticks:1,x:0,y:0}],
    trace:{watch:["pip"],stride:1,impactLog:{limit:1}}}))
' | native-agent/target/release/agentic3d replay_game - | jq '.impactLog'
```

The 1 kg sphere approaches at 2000 mm/s. The ramp rises 1 mm per 3 mm, giving a reflected impulse of approximately `[-1200, 0, 3600]` kg·mm/s. Try `meshCatch(1)` to drop through the opening or `meshCatch(-50, "box", 10)` to raise the deck 10 mm during the tick.

The standalone solver uses two-sided triangles and one contact normal per body and mesh pair. It merges coplanar supports into up to four points. Use separate bodies for walls and floors that must support a load simultaneously. Cylinders use a 64-sided prism. Continuous sweeps test relative translation and acceleration. Rotation uses a bounded numerical search that can exhaust its budget near grazing contact. A pair already in contact can miss a second feature on that mesh during the same interval. Sensors still use the proxy.

### Stop on a landing

In a walking scene, give a fixed root part the body settings `{"type":"fixed","shape":"box","contactSurface":"mesh"}`. Its triangles define the walkable surface. Holes stay open and either winding works. Walking casts use a bounding volume hierarchy and return the original zero-based face index in `characters[id].groundTriangle`. Indexed assets keep double precision for collision queries. Boxes use separating axes, cylinders use an inscribed 64-sided prism, and a sphere tests triangle faces, edges and vertices. Rigid sensors still query the box proxy. Walkers and dynamic primitives can share the same triangle surface.

A support watch identifies a walking `entity` and a `phase` of `begin` or `end`. Omit `ground` to detect changes between grounded and airborne states. Give a ground ID to monitor one solid, or add `triangles` to group 1–256 faces of a mesh into a region. Moving between faces in one region keeps the same support. A departure reports the previous face. A landing reports the new face. The first matching substep is recorded and the tick finishes before sampling.

Use `stop` in `simulate`, `trace.stop` in `replay_game`, or replace `kind` with `type` in a game rule's `on` field. This example stops after landing on the far side of the gap in [Skywell](../examples/skywell.json).

```sh
jq --slurpfile scene examples/skywell.json \
  '. + {scene:$scene[0],trace:{stride:100,stop:{kind:"support",entity:"pip",phase:"begin",ground:"deck",triangles:[10,11]}}}' \
  examples/replays/skywell.json | native-agent/target/release/agentic3d replay_game - |
  jq '{breakpoint,ticks:[.samples[].tick]}'
```

The recording leaves the deck on tick 37, lands on face 11 at tick 68 and wins at tick 89 if played through. The stop above returns samples at ticks 0 and 68. For `simulate`, `steps` is the requested limit and the last frame's `step` is the actual stopping tick. A requested stop returns `breakpoint: null` when no transition matches.

### Inspect a shape sensor

Set `sensor: true` on a fixed or dynamic sphere, box or cylinder in `physics.bodies`. Both layer masks must allow the pair. The sensor observes the full shape of each enabled solid body without applying a collision impulse. Use `enter` or `exit` with the sensor as `entity` and an optional solid body as `other`. Choose one sensor type per entity. Solid contact, impact and touching checks require solid bodies.

In Signal Run the disc enters the first pad at tick 36. To inspect its exit at tick 37, substep 1, run this from the repository root.

```sh
jq --slurpfile scene examples/signal-run.json \
  '. + {scene:$scene[0],trace:{watch:["disc"],stop:{kind:"sensor",phase:"end",entity:"pad0",other:"disc"}}}' \
  examples/replays/signal-run.json | native-agent/target/release/agentic3d replay_game -
```

The `sensors` report lists current `overlaps` as sensor/body pairs and the tick's `events` with phase and substep. Use stride 1 for a complete history. Shape events precede spherical game triggers. Each authored substep can report a begin and an end for a complete transit. The solver checks accepted intervals with linear translation and shortest-arc rotation. It can miss extra turns or curved movement within an interval. Resetting a pose starts a fresh sweep at the destination.

### Trigger a force when crossing a gate

A game entity can have a spherical sensor with a positive radius up to 10,000 mm. Its center follows the part hierarchy. The sensor watches the player by default or a dynamic body named in `watch`. An `enter` or `exit` rule names the sensor as `entity` and can specify the watched body as `other`. The center of the watched body determines membership, including the boundary. The first sample after a step inside emits an entry. A complete crossing between outside samples emits entry and exit in one tick. The test uses linear relative motion between samples and can miss curved paths.

Spherical game sensors emit in entity declaration order before contact and action events. Rules then execute in declaration order. A force triggered on tick T acts from T+1 through T+ticks inclusive (1–12,000 ticks). Each tick resolves local directions and application points using the current pose. Timed forces and pre-scheduled loads add in activation order. The player rejects new rule forces when 4,096 are already active.

```json
{
  "on": { "type": "enter", "entity": "first", "other": "glider" },
  "once": true,
  "actions": [
    { "type": "force", "target": "glider", "space": "world", "newtons": [0, 0.1, 0], "ticks": 10 }
  ]
}
```

[Glide Relay](../examples/glide-relay.json) assigns thrust to the action button and scoring to two gates. Its [recording](../examples/replays/glide-relay.json) fires on ticks 61 and 401 and wins at tick 475. Idle flight loses at tick 560. Use the [desktop player](../docs/DESKTOP.md#native-rust-player) to try the timing.

## Replay directional input

Pass the same recording to `simulate` and `export_glb` using CLI or MCP. This example extracts the physics scene and the tug controller from Cargo Push. The tug reaches the crate at tick 29 and the crate reaches the dock at tick 165. This physics-only export runs all 240 ticks. Use `replay_game` above to stop at a win or loss.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq '{base:1,label:.name,scene:.,select:[]}' examples/cargo-push.json | "$agent" replace -
jq --slurpfile replay examples/replays/cargo-push.json '
  .game.player as $target | $replay[0].inputs as $inputs |
  {steps:($inputs | map(.ticks) | add),
   control:(.game.entities[$target].controller + {$target,$inputs})}
' examples/cargo-push.json > "$AGENTIC3D_HOME/run.json"
"$agent" simulate - < "$AGENTIC3D_HOME/run.json" | jq '.contactSpans'
jq '{motion:.}' "$AGENTIC3D_HOME/run.json" | "$agent" export_glb -
```

Use one dynamic target with speed in mm/s (0 to 10,000, excluding zero) and response in inverse seconds (0 to 60, excluding zero, default 10). Each run holds x and y in [-1, 1] for 1–600 ticks. Durations must total `steps`. Use zero axes to brake. The controller limits diagonal speed and uses displacement over the previous tick to measure velocity after collisions. It applies one impulse per tick before scheduled impulses and forces. This path rejects action presses and supports directional movement only.

## Deliver an animated model and a still

Use `motion` inside `deliver` on native edit, replace or restore. The GLB takes its part tracks from the editable scene. The PNG uses the pose at `time` in seconds. In the [Beacon hop](../benchmarks/hop/README.md) project, after loading the revised clip, this command makes a temporary bundle without changing history.

```sh
"$agent" render '{"bundle":true,"time":0.5,"motion":{"fps":30},"width":320,"height":240,"samples":8,"sampler":"split","denoise":"guided"}'
```

Pass the same options without `bundle` inside a save's `deliver` object. The manifest records both options and verifies checksums for the animated model, editable scene and still before publishing. The default rate is 30 fps, with a range of 1–240. Linear translations can retain just their original keys. At least one part track is required. Use a separate export for physics steps, replay or product subsets. The standalone `export_glb` command continues to accept either `time` or `motion`.

## Sample and export motion

The [copper vane](../examples/animation.json) rises and turns through 360 degrees over four seconds. Its camera zooms and its key light brightens. [Download the moving GLB](vane.glb) or generate it in a new workspace.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
printf '{"base":1,"label":"Copper vane","scene":%s,"select":[]}' "$(cat examples/animation.json)" | "$agent" replace -
"$agent" sample '{"time":1,"select":["/parts/vane/rotation","/camera/span"]}'
"$agent" render '{"time":1.25,"width":512,"height":360,"samples":64}'
"$agent" export_glb '{"motion":{"fps":60}}'
```

At one second the vane has turned 90 degrees and the camera span is 19.5 mm. The CLI and MCP share these commands.

- `sample` accepts nonnegative playback seconds. For an unfamiliar project, try `"$agent" inspect '{"find":"hood"}'`. Search matches substrings of part IDs, asset IDs referenced by parts, procedural shape kinds, material references, material IDs, kinds, colors, instance IDs and prefab names, ignoring case. Matching instances include the authored prefab name, position and any rotation. Use 1–80 characters. Results contain up to 12 direct matches plus the materials used by matching parts. Pass the returned `next` as `offset` with the same query and revision to continue. The `total` counts direct matches only. Search skips geometry evaluation. It reads authored records, so a generated ring can have zero explicit parts and many visible stones.

Search includes the source finish fields (roughness, IOR, dispersion, attenuation distance and grain when present). Remove the extra `partCount` field before copying a material into an edit. Check `partCount` before recoloring. In Beacon Steps, `hood` and `gem` both reference `coral`. Search for `coral` to see both. For a hood-only change, copy the material under a new ID and assign it to the hood in the same edit. Use `select` separately when you know the path.

Omit `select` for the scene with its animation intact. Set `freeze:true` to remove tracks from the sampled scene, up to 60 seconds. The returned scene can be saved with `replace`.
- `render` samples the same clock at time zero by default. It applies part position and rotation, camera eye, target, span, aperture and focus distance, light position and power, and exposure. Use `changes` to preview a replacement animation. An `edit` with `"animation":null` removes it from the next revision.
- `export_glb` defaults to the authored rest pose. Supply `time` for a single pose or `motion` for one entire clip. Only part transforms travel with the GLB. Camera, lights, exposure and player looping settings stay in the project. The exporter preserves parent pivots independently of mesh dimensions.
- The source sampler handles step, linear, smoothstep, smootherstep, uniform cubic B-spline position controls, loops and composed timing delays. The GLB keeps step keys and approximates curved motion with linear samples and quaternion interpolation. The sampling rate defaults to 30 and accepts 1–240 fps. The exporter retains authored key times, adds samples for large rotations and rejects colliding float32 timestamps or more than a million samples across tracks.

The [playback test](../tools/native-motion-parity.mjs) validates the GLB, samples two clips in Three.js and compares world matrices against the full host. This covers the tested poses and leaves continuous-time error between samples unbounded.

## Generate and render jewelry

![Native CPU render of the band with pale blue stones](band.png)

Run this from the repository root after building the executable. It starts a fresh history, imports the [Allegra scene](../examples/allegra.json) into revision 2 and renders a [temporary blue variation](../examples/band-render.json). The GLB uses the saved materials. The last command creates revision 3 with a larger inner diameter.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
"$agent" generators
printf '{"base":1,"label":"Band","scene":%s,"select":[]}' "$(cat examples/allegra.json)" | "$agent" replace -
"$agent" render - < examples/band-render.json
"$agent" export_glb '{"revision":2}'
"$agent" edit '{"base":2,"label":"Resize","changes":{"parameters":{"innerDiameter":18}},"select":[]}'
```

The CLI and MCP tool `generators` return the parameter schemas. Use `eternity-band` with materials `metal` and `stone`, or `torus` with `surface` and a tube radius smaller than the main radius. Generated names are reserved. The band repeats round brilliants across three rows. For individual cuts, add a named shape such as `"shapes":{"gem":{"kind":"diamond","cut":"pear"}}` and reference it from a part with `"shape":"procedural","asset":"gem"`. Available cuts are round, oval, pear, cushion, princess and emerald. All accept the band's table ratio and crown and pavilion angles.

### Tint glass by thickness

Set `attenuationDistance` on closed glass parts to interpret the material color as transmission through a reference thickness of 0.001 to 1,000,000 mm. Larger values produce paler glass. Omit it for the original per-crossing tint. From the Allegra project above, try this preview.

```sh
"$agent" render '{"revision":2,"changes":{"materials":{"stone":{"color":"#80baf0","attenuationDistance":3,"dispersion":0.035}}},"width":640,"height":480,"samples":96,"sampler":"progressive","sampleSeed":42,"denoise":"guided","toneMapping":"filmic"}'
```

For glass with dispersion, use `sampler:"progressive"` and a sample count divisible by three. [Measured results](../benchmarks/dispersion/README.md) compare colored noise at equal sample counts.

See [matched examples and physical checks](../benchmarks/absorption/README.md). Use separate, non-intersecting glass solids. CPU and Metal still renders trace path lengths. Raster previews can differ.

### Split glass sampling

In the native Rust CLI or MCP server, try `"sampler":"split"` for glass or gemstones visible to the camera. Use this with render, lighting comparisons or deliver. From the band workspace above, compare two shots with the same seed.

```sh
for sampler in progressive split
do
  jq -n --arg sampler "$sampler" '{revision:2,width:320,height:240,samples:12,sampler:$sampler,sampleSeed:1,denoise:"guided"}' | "$agent" render -
done
```

The CPU and Metal tracers use progressive camera samples in split mode. On a valid first hit entering glass, it traces both the reflected and transmitted rays and combines them using their Fresnel weights. The split occurs at most once per camera sample. Later surfaces, internal reflection and invalid directions retain the usual single-path handling. Dispersion keeps the selected wavelength band on both branches. Sample counts still refer to camera samples. A split can increase tracing time. Use multiples of three for dispersion. Compare [error, contrast and timings](../benchmarks/denoise/README.md#split-glass-sampling) before picking a quality budget. The TypeScript host also exposes split sampling for traced renders. The live viewport uses rasterization.

## Deliver an editable project

Set `bundle:true` on `render` for one local delivery. This example uses a fresh workspace and the default lamp. The shell uses jq to read JSON replies.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
manifest=$("$agent" render '{"revision":1,"bundle":true,"width":640,"height":480,"samples":32,"sampler":"progressive","denoise":"guided"}' | jq -r .manifest)
folder=$(dirname "$manifest")
jq . "$manifest"
```

Copy `delivery.json`, `scene.json`, `model.glb` and `render.png` together. The version 1 manifest contains the source revision, a reusable render request, instance and mesh counts, and SHA-256 digests of the other three files. The gallery uses the additional `shot.json` locally. The editable source includes temporary changes and retains any animation or game logic. The GLB captures the sampled pose. Supply `time` or `replay` as for an ordinary still. For motion tracks use `export_glb` with `motion`. This operation leaves history unchanged.

Reopen in another workspace and reproduce the delivery with the same build. Compare hashes locally without embedding the image in an agent response.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
revision=$(jq '{base:1,label:"Reopen",scene:.,select:[]}' "$folder/scene.json" | "$agent" replace - | jq .revision)
copy=$(jq --argjson revision "$revision" '.request + {revision:$revision,bundle:true}' "$manifest" | "$agent" render - | jq -r .manifest)
jq -es '.[0].sha256 == .[1].sha256' "$manifest" "$copy"
```

The compact reply identifies the manifest, revision and render ID. Use `inline:true` to also get the PNG path and an MCP image below the usual size limit. For regular renders, `inline:false` suppresses only the MCP image. Agents need access to the host filesystem to read the saved files.

## Change one part without changing a shared finish

On the default lamp, inspect the stem and check a proposed material name in one read. Use the returned revision as the base for the edit.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
"$agent" inspect '{"find":"stem","select":["/materials/lagoon"]}'
"$agent" edit '{"base":1,"label":"Teal stem","changes":{"parts":{"stem":{"material":{"copyAs":"lagoon","color":"#127c83"}}}},"select":["/parts/stem/material","/materials/lagoon"]}'
```

`copyAs` reads the authored part's material from the original revision, copies every finish field, applies the supplied overrides and assigns the new name to just that part. Other changes in the same patch cannot affect the source of the copy. Unknown parts, occupied names, duplicate destinations and conflicting material definitions reject the operation. A string material ID still selects an existing finish.

Native commands accepting part changes also accept this shorthand for temporary previews. Saved projects contain ordinary named materials and part references. Generated geometry and prefab descendants need an authored part before they can use this operation. Combined `find` and `select` returns the normal search result plus `fields` for the requested JSON pointers. Both read the same revision.

## Change one part without changing a shared shape

The Openwork pendant uses the same extrusion for twelve gold settings. Start with a fresh project, then adjust one edge while preserving both contours and the other eleven settings.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq '{base:1,label:"Pendant",scene:.,select:[]}' examples/openwork.json | "$agent" replace -
"$agent" inspect '{"find":"star0Seat","select":["/shapes/soloSeat"]}'
"$agent" edit '{"base":2,"label":"Narrow bevel","changes":{"parts":{"star0Seat":{"asset":{"copyAs":"soloSeat","bevel":0.18}}}},"select":[],"deliver":{"width":320,"height":240,"samples":4}}'
```

In Rust, `shapePartCounts` counts top-level authored parts using each matched procedural shape. Prefab descendants are excluded. Rust and the SDK both accept `asset.copyAs` on an existing procedural part. Use a fresh shape ID, then override fields of the same shape kind. The copy reads the original revision even if the patch also edits the shared shape. Numeric updates in `changes.set` run last. Saved projects contain an ordinary shape and string asset reference.

Still bundles with `verifiedSha256:true` have passed a read-back check of delivery.json and every listed payload, including optional review HTML, before publication. This checks the files at save time. Recheck the manifest after copying or transferring the bundle.

On an `edit` with `deliver`, Rust compares the complete normalized project against the saved base. A `verifiedChanges` map lists every changed JSON pointer with its old and new scalar values. For example, `{"/materials/gold/color":["#ffc568","#e99478"]}` confirms that only the color changed. An empty map means the saved scene is identical. Structural changes, more than eight differences, changed strings over 80 bytes or pointer paths over 240 bytes suppress the map. When the map is absent, check the scene or the copy receipt below.

For edits confined to `changes.parts` with up to 32 parts, Rust can return `verifiedCopies`. It reconstructs each copy from the saved base, applies the listed overrides and links, and checks equality with the complete normalized candidate. A large override such as a contour is marked `{"replaced":true}`. An absent receipt makes no isolation claim. Save and delivery receipts cover the authored scene. Check the exported mesh separately for tessellation or visibility issues.

## Place and export a product

Run the [lamp request](../examples/grounded-delivery.json) in a fresh workspace. It adds a floor, lowers the assembly 1 mm, verifies foot contact and meters the shade. The floor remains visible in the [render](../benchmarks/exposure/grounded-lamp.png) and editable source. The GLB contains five lamp parts scaled to 90 mm high and a four-second rotation.

```sh
agent=native-agent/target/release/agentic3d
export AGENTIC3D_HOME="$(mktemp -d)"
manifest=$("$agent" render - < examples/grounded-delivery.json | jq -r .manifest)
jq '{ground,product,request}' "$manifest"
"$agent" export_glb '{"product":{"include":["shade","globe"],"heightMm":60,"turntableSeconds":6}}'
```

### Ground a prefab assembly

For `render`, set `ground.floor` to an unrotated root box or `ground.planeZ` to a horizontal plane in world millimeters. The default selection is every assembly root except the floor. Supply `ground.parts` to move specific roots and all their descendants together. The floor must cover the selection. Set `ground.requireContacts` to IDs that must each touch after placement. The default tolerance is 0.001 mm. The report includes measured gaps before and after. For static assemblies, use `ground.instances` to select prefab placements. Once either selection is supplied, the omitted one is empty. Contact IDs refer to expanded objects such as `front_L_pad`. Animated and simulated projects are unsupported here.

Pass `ground.loadXY` in world millimeters to measure the signed distance to the nearest edge of the convex hull spanning floor contacts. Set `ground.minMargin` to reject degenerate support or insufficient clearance. This measures a supplied load point. It cannot predict tipping under acceleration or pressure distribution.

From the project root with a release CLI and a fresh project, try the [stereo](../examples/stereo.json).

```sh
export AGENTIC3D_HOME=$(mktemp -d)
agent=native-agent/target/release/agentic3d
jq '{base:1,label:"Stereo",scene:.,select:[]}' examples/stereo.json | "$agent" replace -
"$agent" render - < examples/stereo-delivery.json
```

After `npm run rigid:build`, run `node --import tsx benchmarks/ground/check.mjs` to compare native, SDK and WebAssembly support measurements and verify the speaker meshes in the GLB.

For `export_glb` or `render` with `bundle:true`, `product.include` or `product.exclude` filters evaluated object IDs. Explicit selection replaces automatic floor exclusion and must retain required contacts. Selection, `heightMm` and `turntableSeconds` affect only the GLB. The clip rotates once around the selected horizontal bounds center in 0.1–3600 seconds. Choose a single pose for product export. Authored or physics motion export uses the separate `motion` option.

Reopen the saved source with the manifest request as above. The saved source already includes placement. The request retains the effective product selection. Run `node --import tsx tools/native-product-parity.mjs` after a release build to compare actual GLB nodes, dimensions and sampled motion with the full host.

### Reduce product geometry

Set `product.maxDeviationMm` to a positive displacement limit in final millimeters. Rust evaluates supported closed triangle grids and open tubes at the requested product scale. Every selected copy of a mesh must satisfy the limit. Any mesh responsible for the top or bottom of the product stays at full detail. Unsupported topologies and meshes without normals stay unchanged. The renderer and editable project retain full detail.

```sh
"$agent" export_glb '{"product":{"heightMm":200,"maxDeviationMm":0.1,"review":true}}'
```

Read `product.detail` for the source and final triangle counts across all placements, the number of distinct meshes reduced and the largest measured displacement. This is a geometric tolerance. Check reflections, fine seams and other appearance changes in the viewer. Identical attribute and index streams also share storage without requiring a tolerance. See the [headphone measurements](../benchmarks/headphones/README.md#native-cli-export) and [parity checks](../tools/native-detail-parity.mjs).

### Deliver an offline product review

Set `product.review:true` in `export_glb`, in a bundled render, or inside `deliver` when saving an edit. The structured `compile_glb` request also accepts `product` with `shot:false`. The raw stdin scene shortcut exports only the model.

```sh
agent=native-agent/target/release/agentic3d
"$agent" export_glb '{"product":{"review":true,"turntableSeconds":8}}' | jq -r .review
```

For an approved preview, pass its ID to `replace` with `"deliver":{"product":{"review":true,"turntableSeconds":8}}`. This reuses the checked PNG and adds an interactive turntable to the exported GLB. Adding render settings requests a fresh trace. See the [timing comparison](../benchmarks/cost/README.md#package-an-approved-preview).

The returned `review` path points to a standalone HTML file containing the exported GLB. Open it locally in a WebGL 2 browser to orbit, zoom, rotate the studio environment, switch wireframe on or download the exact binary. The browser uses real-time shading. Use the rendered PNG to judge the final lighting. Bundles include the page checksum in `delivery.json`. Share the page only if the recipient may also have the model.

The native binary includes a compressed snapshot of the SDK viewer and the Three.js license. No Node installation is required for users. After viewer or dependency changes, run `node --import tsx tools/native-review.mjs` from the project root before building. Add `--check` to compare the snapshot against a fresh build. With Chrome installed, test both viewers using `TEST_CHROME=1 TEST_NATIVE=native-agent/target/release/agentic3d node --import tsx --test tests/product.test.ts`.

## Meter a render

Use the default lamp in a fresh workspace to expose for the shade.

```sh
AGENTIC3D_HOME="$(mktemp -d)" "$agent" render '{"autoExposure":{"objects":["shade"],"targetLuma":165},"sampler":"progressive","denoise":"guided","width":384,"height":256,"samples":32}'
```

CLI and MCP accept `autoExposure:true` for all visible geometry in the frame. Set `objects:"auto"` inside the options object to exclude a dominant backdrop, or supply visible part IDs. An optional `region` with normalized `x,y,width,height` intersects the mask using pixel centers from the top left. The right and bottom edges are exclusive. Defaults are `targetLuma:145` (0–255), `minContrast:45` (0–127.5) and `maxClipping:0.02` (0–1). These are scoring preferences. Use `exposure` from −8 to +8 EV with auto exposure omitted or disabled to set a fixed value.

The renderer traces once, searches exposure on up to 8,192 selected pixels down to 1/16 EV and checks the result on the full mask. Compare `metering.baseline` with `metering.metrics` for those pixels. Top-level metrics cover the whole frame. The report includes initial and chosen EV and any excluded backdrop.

With `bundle:true`, the manifest records the metering report and pins `request.exposure` after animation or replay sampling. Reopening preserves the editable exposure tracks in `scene.json` and reproduces the chosen still without another search.

## Compare materials and lights

Run this [six-color study](../examples/band-variants.json) from the repository root in a fresh workspace. The PNG shows white, champagne, pink, lavender, blue and mint in reading order.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
agent=native-agent/target/release/agentic3d
jq '{base:1,scene:.,label:"Ring",select:[]}' examples/allegra.json | "$agent" replace -
"$agent" render - < examples/band-variants.json
"$agent" render '{"variants":[{},{"lights":{"rim":{"power":0}}},{"lights":{"key":{"size":10}}}]}'
```

The Rust host applies common `changes` first. Each entry in `variants` independently patches existing materials or lights. Use `{}` for a control. Geometry, camera, exposure and sample seed stay fixed. The CPU builds one acceleration structure and traces each look separately. The top-level `png` points to the comparison sheet. Each ordered entry in `shots` includes a PNG, metrics and a gallery ID. Use `inline:false` to skip the MCP image. The comparison leaves revision history unchanged.

Choose 2–8 shots with up to 4,194,304 pixels combined. Omit bundle, product, meters and autoExposure. You can pin one pose across all tiles with `time` and optional `freeze`, or pass one `replay`. Patches to an animated light field are rejected because the track would overwrite the edit on reopening. Save the winning tile for delivery as shown below.

## Save a reviewed preview

Choose a tile by `renderId` and use the review's revision as `base`. In the same workspace as the six-color example, this picks the fifth tile and saves its editable scene, PNG, GLB and manifest.

```sh
"$agent" render - < examples/band-variants.json > review.json
jq '{base:.revision,label:"Sky blue",scene:{renderId:.shots[4].renderId},deliver:{}}' review.json | "$agent" replace -
```

With a render ID, an empty `deliver:{}` or a delivery containing only `product` copies the verified PNG and writes `reusedRenderId` in both receipt and manifest. The mesh export is built from the selected scene. For a larger final render with the selected settings, use `deliver:{"scale":2,"samples":32}`. This retraces the selected scene at double width and height and overrides the sample count. Scale 1 retraces at the original size. The factor must be an integer from 1 to 64 and neither dimension may exceed 4096. The renderer keeps the selected backend, sampler, sample seed, denoising, adaptive setting and tone mapping unless overridden. The reviewed pose and metering carry over when you leave time and replay unchanged. A new time or replay selects a new pose with its authored exposure.

Scale requires a picked render. Omit width, height, preview and settingsFrom when using it. The manifest saves the resulting dimensions, so settingsFrom can reproduce the scaled bundle without scaling again. To use a different aspect ratio, supply explicit width and height without scale. This uses normal defaults for omitted render settings. See the [lamp delivery comparison](../benchmarks/scale/README.md). Omit `deliver` entirely to commit just the scene. A subsequent `restore` can undo the selection.

This works on unbundled native previews with a checksum, including metered exposures. Stale bases and damaged files are rejected. The checksum detects accidental changes within a trusted workspace.

### Combine two approved previews

Use `scene.renderId` for the primary design and `scene.take` for fields from another preview of the same base revision. For example, keep the primary finish, framing and exposure while importing the second preview's entire lighting setup.

```json
{
  "base": 2,
  "label": "Amethyst at sunset",
  "scene": {
    "renderId": "<Amethyst ID>",
    "take": { "renderId": "<Sunset ID>", "only": ["/lights", "/environment"] }
  },
  "deliver": { "scale": 2, "samples": 16 }
}
```

Pass this to `replace`. Both preview checksums and base revisions must match. The 1–32 JSON pointers follow selective restore rules. Each replaces the entire selected value. Paths must exist in the source and cannot overlap. Use an individual pointer like `/lights/key/power` to leave the rest of the light alone. For animated and replay previews the paths address the editable source. The primary pose and any pinned exposure carry through unless overridden. Taking `/exposure` explicitly clears the primary exposure override.

A combined delivery always renders fresh pixels. Empty `deliver:{}` and product-only options retrace at the primary settings. Set scale to 1 to keep the size while changing samples. Retraced picks report the effective image settings in `renderSettings`. Omit deliver to save just the combined design. See the [pendant comparison](../benchmarks/combine/README.md).

### Choose an animation or replay frame

The editable scene retains the authored animation, game rules and initial positions. The PNG and static GLB show the reviewed pose. The host reapplies the preview's changes, grounding and chosen variant to the base revision and checks that sampling or replay reproduces the saved frame. A metered or explicit frame exposure stays in the manifest request so exposure tracks survive. Rendering at a new size inherits the pose and its exposure override unless you specify another time or replay.

Try the following from the repository root. The second tile changes the lane color at the winning tick.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
agent=native-agent/target/release/agentic3d
jq '{base:1,label:"Run",scene:.,select:[]}' examples/lantern-run.json | "$agent" replace -
jq '{replay:.,variants:[{},{"materials":{"blue":{"color":"#cf4e64"}}}],"width":384,"height":256,"samples":24,"denoise":"guided","sampler":"progressive","toneMapping":"filmic"}' examples/replays/lantern-run.json | "$agent" render - > review.json
jq '{base:.revision,label:"Coral lane",scene:{renderId:.shots[1].renderId},deliver:{}}' review.json | "$agent" replace -
jq '{revision:3,inputs:.inputs}' examples/replays/lantern-run.json | "$agent" replay_game -
```

![Lantern Run win with blue and coral lanes](../benchmarks/cost/lantern-sheet.png)

To reproduce the still elsewhere, import the delivered `scene.json` and use `delivery.json`'s `request` as the render arguments. Use the replay inputs from that request with `replay_game` to verify gameplay independently.

## Search studio lighting

Use `render` with `lighting:"studio"` to compare the original panels and six camera-relative additions. The sheet reads left to right, starting with the original, then soft, strip and side lighting from the left, followed by those styles from the right. The host skips rigs outside the scene bounds. Choose `lighting:"camera-fill"` for a single extra panel behind the camera. The renderer preserves authored lights and generates unique names.

Use `lighting:"fill-sweep"` to test the original and five camera fill powers in one request. The order is original, standard, half, double, quarter and quadruple. Powers are relative to the standard panel after its power cap. Duplicate capped levels are skipped. Each setup gets its own automatic exposure. Use `winnerOnly:true` to reduce response size and `verify.alternatives:5` with final width, height and samples to recheck all levels. [Compare five projects](../benchmarks/cost/README.md#compare-camera-fill-powers).

Run the [studio search](../examples/studio-search.json) in a fresh workspace.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
agent=native-agent/target/release/agentic3d
jq '{base:1,scene:.,label:"Ring",select:[]}' examples/allegra.json | "$agent" replace -
"$agent" render - < examples/studio-search.json > search.json
jq '.shots[.winner]' search.json
jq '{base:.revision,label:"Selected lighting",scene:{renderId},deliver:{}}' search.json | "$agent" replace -
```

Each candidate gets independent exposure optimization over the same visible foreground. The score rewards target brightness and contrast, with penalties for clipped pixels and shadows below 40% of target brightness. Higher scores win and ties keep the earlier setup. This metric cannot judge artistic intent or the appeal of reflections. Use the sheet to check the result visually. To compare finishes at fixed exposure, use `variants` instead.

Set `autoExposure` to an object to select a subject or region. Omit manual exposure, bundle, product, variants and meters. The combined limit is 4,194,304 pixels. Use `winnerOnly:true` to return just the selected shot and skip sheet composition. All candidates remain in the gallery. With a full response, `png` is the sheet, `winner` is a zero-based index, and `renderId` selects the winning frame. A chosen setup can also be [saved at higher resolution](#save-a-reviewed-preview).

### Check the lighting at delivery quality

Use [verified-studio.json](../examples/verified-studio.json) in place of studio-search.json above. It renders seven 96 × 64 previews at four samples, then compares the original lights and two highest-scoring additional setups at 240 × 160 and 24 samples. The selected PNG can be committed with `deliver:{}`.

```json
{
  "lighting": "studio",
  "width": 96, "height": 64, "samples": 4,
  "verify": {"width": 240, "height": 160, "samples": 24, "alternatives": 2}
}
```

Each finalist keeps its preview exposure. Both stages use the same subject selection, including the identity of any automatically excluded backdrop. The host recomputes visible pixels and scores at the requested dimensions. Matching width, height and sample count reuse the preview images. Otherwise the second batch reuses packed geometry and builds one more acceleration structure.

Only finalists enter the gallery. They appear in preview order. `previewWinner` indexes the original preview list. Compare it with `shots[winner].previewIndex` to see whether the recommendation changed. With `winnerOnly:true`, use the top-level `previewIndex` instead. Indices start at zero.

The option `alternatives` defaults to one. Pick up to six to check all the added studio setups. The original lights are always included. Each stage has its own combined limit of 4,194,304 pixels. A small shortlist can miss a setup that would score better at delivery quality.

## Compare exposures

Use `render.meters` in the Rust CLI or MCP for the full host's `exposure_study` workflow. Try four looks in a single request.

```sh
"$agent" render '{"meters":[{},{"objects":"auto"},{"targetLuma":185},{"targetLuma":110}],"width":384,"height":256,"samples":32,"sampler":"progressive","toneMapping":"filmic","denoise":"guided"}'
```

Provide one to eight objects with the same fields as `autoExposure`. Each starts from the sampled frame's original exposure. The renderer validates all masks before tracing, filters once and writes a gallery entry per result. The combined output limit is 16,777,216 pixels. Omit `exposure`, `autoExposure`, `inline` and `bundle` for a study.

The ordered `shots` array includes PNG paths, render IDs, metering reports and `changes.exposure` for edits. For a final delivery, replace `meters` with the chosen top-level `exposure` and set `bundle:true` on the same request. The explicit override applies after any animated exposure track. The study itself leaves the revision unchanged.

## Render a saved revision

![Copper and opal lamp rendered by the native CPU backend](lamp.png)

From a fresh workspace, render the initial lamp with the [saved studio settings](../examples/lamp-render.json). The example uses a third rectangular light, a progressive sampler with a fixed seed, adaptive sampling up to 128 samples per pixel, denoising and filmic tone mapping.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
"$agent" render - < examples/lamp-render.json
"$agent" renders '{"revision":1,"includeScene":true}'
```

The `render` tool reads a revision, applies optional temporary `changes` and writes a PNG and a scene snapshot under `renders/r<revision>-…`. The receipt includes the file path, display luminance, clipping fractions and sample counts. By default ordinary MCP renders include the image for PNGs smaller than 3 MB. Both hosts read the same gallery through `renders`. A render leaves the revision history untouched.

For fast previews on the native CPU host, try the following setting.

```sh
"$agent" render '{"width":320,"height":240,"samples":4,"sampler":"progressive","denoise":"guided"}'
```

Guided filtering uses the primary hit’s material, normal and depth. It adds 24 bytes per pixel of guide storage. On metal and glass it estimates noise from the variation between light paths. Mixed materials and procedural grain use color-based weights. Raise the sample count for small highlights, reflections and transparent materials. See the [glass and metal comparison](../benchmarks/denoise/README.md#glass-and-metal-previews). Boolean `true` keeps the original filter and `false` disables filtering. The TypeScript host accepts only the boolean modes.

Try `"sampler":"paired","samples":16,"denoise":false` on CPU or Metal for scenes with matte surfaces. This keeps split glass sampling and reuses the random choice between diffuse and glossy reflection to sample the outgoing direction. [Three sequence tests](../benchmarks/paired/README.md) showed less overall noise with mixed results on small metal details. Keep the original sampler when reproducing a saved image.

For low-sample previews of matte characters and props, try `"sampler":"split","denoise":"diffuse","samples":8`. The native CPU and Metal tracers record how many primary rays hit each of two matte materials in a boundary pixel. At 2–16 samples the Rust filter uses that ratio to blend nearby colors, retaining some of the pixel's own shading. It falls back to the normal filtered pixel when either side lacks unmixed neighbors. The filter also uses estimated noise on matte surfaces. It works on independent frames, so there is no history buffer or required frame order. Fine surface detail can soften. See [motion results and limitations](../benchmarks/hop/README.md#full-motion-and-material-boundaries).

For [edge-focused previews](../benchmarks/edges/README.md), pass `{"samples":32,"adaptive":"edges","sampler":"paired","denoise":"studio"}` to render or deliver. The CPU and Metal backends trace half the budget rounded up, then continue to the cap for invalid or mixed primary guides and detected dispersive paths. Textures and background misses can also trigger the full budget. Subpixel details missed in the first half and boundaries with matching material IDs and normals can go undetected. This mode allocates surface guides even without denoising. Read `sampling.mean` and `sampling.total` for actual primary sample counts. The denoising footprint follows the initial budget. Use `adaptive:false` for fixed samples or `adaptive:true` for variance-based convergence.

For thin highlights on polished surfaces, try `"denoise":"studio"` at 32 samples. Below 8 samples it follows smooth. At 8 samples and above, [studio previews](../benchmarks/dial-light/README.md) smooth continuous planar matte regions and rough metal reflections (roughness at least 0.25). This extra pass skips pixels with fewer than 8 samples and stops at surface or contrast changes. [Above 16 samples](../benchmarks/transition/README.md), the wide diffuse pass and two-material coverage estimate fade as more rays contribute. Mixed matte boundaries transition to the finer filter by 32 samples. Textured pixels and reflective boundaries retain the finer pass above 16 samples. Large denoising passes share up to eight CPU workers, including when Metal traces the rays. Fine detail can soften. See the [matte comparison](../benchmarks/matte/README.md) and the original [CPU and Metal comparison](../benchmarks/gloss/README.md).

For a smoother matte preview at 2–16 samples, use `"denoise":"smooth"`. This adds a variance-weighted pass across nearby surface samples. It costs extra time and can soften fine details. Outside that range it behaves like `diffuse`. See [paired frames and timings](../benchmarks/smooth/README.md).

For isolated bright speckles on matte surfaces, try `"denoise":"robust"` with at least four samples. The native CPU renderer records diffuse path variance. Before guided filtering, Rust checks for an unusually bright, noisy pixel with at least five neighboring pixels of the same material at similar depth and orientation. It scales RGB together to keep hue. Glass, metal, grain and mixed coverage skip this extra step. Real concentrated light on a matte surface can also look like an outlier. Check fine caustics against a higher-sample unfiltered image before delivery. See the [comparison](../benchmarks/denoise/README.md#diffuse-outliers).


The Rust host evaluates transforms, packs geometry and area lights, calls the shared C++ ray tracer in memory and develops the linear image in Rust. Both `auto` and `cpu` select CPU. The limit is four million triangles per frame. The display supports standard and filmic curves. Glass dispersion, grain, aperture and environment rotation affect native images. Static GLB export omits the studio shot and those render effects.

After installing full host dependencies and building both hosts, run `node --import tsx tools/native-render-parity.mjs` from the repository root. It compares CPU output and gallery snapshots on seven trials. Small pixel differences can result from differences in mesh tessellation and floating-point arithmetic.

## Shared project history

The CLI and MCP server expose the same tools. Run `agentic3d help` for schemas. Supply a JSON object after the tool name or use `-` to read the arguments from stdin. The inline `compile_glb` shortcut above works independently of SQLite.

Use a new directory to try this example. When opening an existing project, set both hosts to the same absolute `AGENTIC3D_HOME`. Both use `studio.sqlite`. The first host to open an empty workspace seeds revision 1. Rust starts with the lamp and the full host starts with a ring.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
"$agent" inspect '{"select":["/materials/shell/color"]}'
"$agent" edit '{"base":1,"label":"Blue shade","changes":{"materials":{"shell":{"color":"#2967ae"}}},"select":[]}'
"$agent" export_glb '{"revision":2}'
"$agent" restore '{"base":2,"label":"Original finish","revision":1}'
"$agent" history '{"limit":3}'
```

Use `replace` with `base`, `label` and a complete `scene` to start a different scene. An edit replaces individual parameters or shape definitions, merges named parts, lights and materials, updates camera fields or replaces the name and exposure. A null part removes it. Every write validates the resulting scene and requires the current revision as its base. If another agent commits first, inspect again and reconcile the changes. Restore appends a revision and retains the original.

Omit `select` for the scene or use up to 32 JSON pointers. Large selected values above 512 bytes return a byte count and SHA-256 digest of the host’s compact JSON representation. Key order and numeric formatting can affect digests.

### Edit individual numbers

Use the same JSON pointer for inspection and editing. This example moves the camera vertically while preserving the other two coordinates.

```sh
"$agent" inspect '{"select":["/camera/eye/2"]}'
# Use the revision returned by inspect as base. This example assumes revision 1.
"$agent" edit '{"base":1,"label":"Raise camera","changes":{"set":{"/camera/eye/2":19}},"select":["/camera/eye/2"]}'
```

Native edits also accept flat keys for existing scalar and array fields, for example `{"changes":{"materials.Mint.color":"#ffcf52","camera.eye":[12,-8,7]}}`. Use collection.ID.field for parts, materials, lights, shapes and instances. The first and last dots delimit the ID, so literal dots within IDs are preserved. Camera, parameters and environment use group.field. Use nested edits for new fields, objects, null, shape kind replacement, combining edits with `set`, or editing the same group with nested keys. Both forms use the same validation and undo history.

`changes.set` maps 1–32 paths to numbers. It runs after ordinary changes and before scene validation. Each path must resolve to an existing numeric value. Use zero-based array indices without leading zeros. The version and generator are read-only. A malformed path, missing field or invalid result rejects the whole edit. After a stale revision, inspect the affected array again because its order may have changed. SDK conflict review treats the containing array as one field.

To locate a control in an unfamiliar project, try `inspect {"find":"glass"}` or search for a shape kind such as `loft`. Matching parts report the asset ID and linked procedural kind. The optional `controls` map lists current numeric shape fields and loft section heights by pointer. It includes each linked shape once per page. When `moreControls` is true, the page exceeded 32 controls. Use a narrower part query or select individual paths. If several parts use the same asset, a shape edit affects all of them.

For an existing Solara project, `{"set":{"/shapes/part4/sections/2/z":10.8}}` changes one glass section without repeating its profile or neighboring sections. Use the same changes with `export_game` to preview from a revision or with `edit` and `deliver.winningInputs` to commit the verified game. [Measured example](../benchmarks/cost/README.md#revise-a-glass-panel).

History and inspection work for other scene types too. Inspection reports `unsupported` when geometry counts are unavailable. Use the [full host](../docs/AGENT-BUILD.md) for other procedural shapes, advanced physics and skinned animation. There is no implicit Node fallback. The [interoperability test](../tools/native-parity.mjs) exercises both hosts on the same temporary database.

## Indexed assets and OBJ

The [twin wedges](../examples/mesh.json) share a single indexed asset across two materials. Run `native-agent/target/release/agentic3d compile_glb < examples/mesh.json` to export both. For an editable project, use `replace` or patch `assets` and `parts` together with `edit`. Each asset entry replaces its entire previous definition. Parts refer to the asset by name, so changing its geometry updates all instances.

This example starts in a fresh workspace, imports a panel, audits its four open edges, and adds it to the lamp.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
"$agent" import_obj '{"base":1,"label":"Panel","name":"panel","text":"v 0 0 0\nv 4 0 0\nv 4 2 0\nv 0 2 0\nf 1 2 3 4"}'
"$agent" audit_meshes '{"asset":"panel"}'
"$agent" edit '{"base":2,"label":"Place panel","changes":{"parts":{"screen":{"shape":"mesh","asset":"panel","material":"shell","dimensions":[4,2,1],"position":[8,0,1]}}},"select":[]}'
"$agent" export_glb '{"revision":3}'
```

OBJ accepts triangles and planar convex faces with up to 256 corners. Negative indices and explicit normal seams are supported. UV references are checked and discarded. The importer ignores grouping and material directives and never opens external files. The limit is 8 million UTF-16 code units, 100,000 output vertices and 200,000 triangles per asset.

Inline assets use flat `positions` and zero-based `indices` arrays with optional per-vertex `normals`. Each axis is centered and fitted to the part dimensions. Flat axes stay flat. Set `reference` with `min` and `extent` to keep the normalization fixed across edits. Triangles must survive conversion to 32-bit positions.

Use `audit_meshes` with optional `changes.assets` to preview replacements without committing. Results count boundary edges, edges shared by more than two faces, winding conflicts, and supplied normals facing away from a triangle. Split indices count as distinct edges. The default page has 16 assets, with `offset` and `limit` up to 64 per page. Repair plans and subdivision evaluation still require the full host.

## Check surface contact

Run the read-only CLI or MCP operation on two evaluated object names. Use a revision, temporary changes, animation time or a replay to test adjustments without saving.

```sh
"$agent" surface_contact '{"first":"Chassis","second":"UpperDeck"}'
"$agent" surface_contact '{"first":"Chassis","second":"UpperDeck","changes":{"parts":{"UpperDeck":{"position":[0,0,95]}}}}'
```

The [camera check](../benchmarks/camera/contact.mjs) returns `crossing` at triangles [225,223] for both finishes and `separate` for the raised deck. Indices start at zero on each evaluated mesh and can change when remeshed. A crossing can be intentional.

To enforce fit before committing, add `contacts` to `edit`, `replace` or `restore`. The following example permits touching and flush overlap.

```json
{"base":2,"label":"Fit lid","changes":{"parts":{"lid":{"position":[0,0,10]}}},"contacts":[{"first":"case","second":"lid","allow":["touch","coplanar"]}],"select":[],"deliver":{"preview":true}}
```

Checks use the normalized candidate in its rest pose, even when a delivery requests an animation frame. Use `surface_contact` to check other times. Supply 1–16 pairs. A failed check reports its zero-based position and observed relation before rendering or saving. Successful receipts include the ordered reports. All pairs share the sweep budget.

The strongest observed triangle relation wins in this order.

| Relation | Evidence |
|---|---|
| crossing | Transverse intersection through both triangle interiors |
| coplanar | Positive area shared in a plane |
| touch | Point or edge contact on a triangle boundary |
| separate | No detected surface contact, with null triangle indices |

Fully nested solids can have separate surfaces. A seam aligned exactly with triangle edges can register as touch. This check skips degenerate triangles and uses floating point tolerances in millimeters. It reports an error after 20 million candidate pairs on the sweep axis. It does not measure penetration depth or certify manufacturing clearance.

## Round the edges of a box

A `sweep` carries a circular or elliptical cross section along a 3D path, for example `{"kind":"sweep","path":[[0,0,0],[0,0,20],[8,0,28]],"radius":2,"caps":["round","flat"]}`. Use 2–128 path points, 6–96 segments (default 32) and either one radius or one pair of radii per point. Open ends default to flat caps. Repeat the first point to close a loop with circular radii and matching end sizes. The solver rejects sharp reversals, overly thick bends and spans that lack a separating plane. The part dimensions scale the resulting normalized mesh.

### Divide a sweep into material bands

In a native project edit, replacement or preview, omit both `position` and `dimensions` on a new procedural sweep part to use the authored path in its parent's coordinate system. Rust measures the complete mesh including caps. It stores explicit transforms for SDK compatibility. Later path edits keep those saved transforms. Raw `compile_glb` input requires explicit transforms.

Set `sweepSpans` to a half-open range of path intervals. The example below uses the first two intervals for insulation and the last for a connector. The join shares positions and normals without an internal cap. Omit the range or set it to null to use the whole sweep.

```json
{
  "shapes": {
    "lead": {"kind":"sweep","path":[[0,0,0],[0,0,8],[6,0,14],[14,0,14]],"radius":1,"caps":["round","flat"]}
  },
  "parts": {
    "insulation":{"shape":"procedural","asset":"lead","sweepSpans":[0,2],"material":"base"},
    "connector":{"shape":"procedural","asset":"lead","sweepSpans":[2,3],"material":"shell"}
  }
}
```

Use this object as `edit.changes` with the default lamp materials. Mesh contact surfaces collide only with the selected triangles. STEP and STL require all spans exactly once in one world pose. Filtering out a band by material rejects the incomplete shell. See the [desk lamp check](../benchmarks/cost/README.md#derive-sweep-placement).

### Loft a solid through sections

A loft connects convex XY profiles along increasing Z. Use 2–64 sections with the same 3–32 points per section, counterclockwise and aligned from one section to the next. Omit the repeated closing point. This edit creates a housing 12 mm wide, 8 mm deep and 9 mm tall.

```json
{
  "shapes": {
    "taper": {
      "kind": "loft",
      "rounding": 1,
      "sections": [
        {"z":0,"profile":[[-6,-4],[6,-4],[6,4],[-6,4]]},
        {"z":9,"profile":[[-4,-2],[4,-2],[4,2],[-4,2]]}
      ]
    }
  },
  "parts": {"housing":{"shape":"procedural","asset":"taper","material":"base"}}
}
```

Use the object as `edit.changes` with the default lamp materials. Omitting both placement fields stores the sampled bounds as position and dimensions for a new part or prefab child. Later edits preserve the stored transform. For rounded panels the sampled outline can lie inside the control points.

Set `rounding` from 1–12 for perimeter sampling and `steps` from 1–16 for intervals between sections. Both default to 4. A value of 1 preserves corners or directly connects adjacent stations, respectively. Optional `creaseAngle` controls smoothing in degrees from 0 to 180. The generator limits the unsplit mesh to 65,536 vertices including cap centers. [See the measured edit and CAD checks](../benchmarks/cost/README.md#derive-loft-placement).

### Revolved and rounded shapes

A `heightfield` turns a rectangular grid into a closed mesh with side walls and a flat bottom. For example, `{"kind":"heightfield","heights":[[0.5,1,0.75],[0.2,0.6,0.4]],"diagonal":"falling","creaseAngle":0}` has three X columns and two Y rows. Use 2–128 samples per axis. Each elevation is a fraction of the part height in [0.0001, 1] measured from its bottom. The default rising diagonal joins the low X, low Y and high X, high Y corners. Falling joins the opposite pair. See [terrain](../examples/terrain.json). This covers mesh generation. Specialized grid editing and terrain collision acceleration are separate capabilities.

A `lathe` revolves a profile of 2–128 radius and height pairs around Z. Only endpoints may touch the axis. Open ends close to the axis automatically. For example, `{"kind":"lathe","profile":[[12,0],[10,4],[6,6]],"segments":96}` makes a tapered solid. Use 8–256 segments (default 96).

For a ring, sleeve or open winding key, set `closed:true`. The last profile point connects directly to the first, keeping the central opening clear. Use a simple outline of 3–128 positive-radius points without repeating the first point. Either winding works. For example, `{"kind":"lathe","closed":true,"profile":[[5,-1],[7,-1],[7,1],[5,1]]}` makes a hollow sleeve. Set the procedural part dimensions to [14,14,2] to retain those proportions. See the [songbird keys](../benchmarks/songbird/README.md#follow-up--hollow-geometry).

Define a named shape such as `{"kind":"roundedBox","size":[118,78,6],"radius":2,"segments":3}` under `shapes`. Set the part's shape to `procedural`, its asset to the shape name and its dimensions to the desired final size. Matching dimensions preserve the authored radius. The default is a unit cube with radius 0.1 and five segments. Use 1–16 segments and a radius strictly below half the shortest side. The generator rejects collapsed vertices at mesh precision. In Moon Orchard the rounded base is visual geometry. A separate box supplies the physical deck.

## Wrap a rounded box

Add a top-level part in a project edit or replacement. For example, the following changes add one raised strip to a part named Case with an existing accent material.

```json
{"parts":{"Trim":{"shape":"wrap","parent":"Case","along":"y","material":"accent","offset":3,"width":2,"thickness":0.2,"degrees":75}}}
```

Use a new part name that is also available in shapes. The parent must be a procedural roundedBox with dimensions equal to the profile size. The strip runs along local x or y on the +Z face and follows both shoulders through 1–90 degrees. Offset defaults to zero and moves along the other horizontal axis. Keep the full width between the side fillets. Thickness starts at 0.001 mm and must be less than the radius. Half the thickness sits inside the parent on the flat face.

The native authoring step expands the shorthand into a named extrusion and parented part. Its pose follows the parent. The profile is baked when saved, so regenerate it after a parent size or radius change. For raw geometry APIs use the expanded scene. See [two verified edits](../benchmarks/wrap/README.md).

## Extrude a polygon with holes

Open the [pendant source](../examples/openwork.json) directly in Rust. The [reference render](../benchmarks/extrusion/openwork.png) uses the original four extrusions and one diamond profile.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq '{base:1,label:"Pendant",scene:.,select:[]}' examples/openwork.json | "$agent" replace -
"$agent" render '{"revision":2,"bundle":true,"width":960,"height":960,"samples":144,"sampler":"progressive","denoise":"guided","toneMapping":"filmic"}'
"$agent" edit '{"base":2,"label":"Narrower bevel","changes":{"shapes":{"tracery":{"bevel":0.15}}},"select":["/shapes/tracery/bevel"]}'
```

For any existing native shape, omit `kind` to merge changed fields. Providing `kind` replaces the whole definition. Arrays such as `holes` replace the previous array. Every part referencing a profile sees the change. Preview with the same `changes` object on `render` or `export_glb`.

A rectangular frame can use this entry in `shapes`.

```json
{
  "frame": {
    "kind": "extrude",
    "polygon": [[0,0],[16,0],[16,10],[0,10]],
    "holes": [[[2,2],[14,2],[14,8],[2,8]]],
    "depth": 3,
    "bevel": 0.25,
    "creaseAngle": 30
  }
}
```

Reference it with `"shape":"procedural","asset":"frame"`. The profile is normalized to the part dimensions. Use `[16,10,3]` to preserve this example's dimensions in millimeters. Each contour accepts 3–128 points in either winding with implicit closure. Coordinates range from −10,000 to 10,000. Use at most 32 holes and 1,024 points in total. Intersecting, touching, nested or collapsed contours are invalid. Depth defaults to 1 and ranges from 0.001 to 10,000. Bevel defaults to zero and must be below half the depth. Optional crease angle in degrees controls which adjacent faces share normals before resizing. Zero gives separate face normals. Omitting it smooths the indexed mesh.

[Verification](../benchmarks/extrusion/README.md) covers GLB geometry, delivery replay, collision tests and partial edit costs.

## Drill a plate

The [flange](../examples/flange.json) has a central bore and eight holes on a pitch circle. Build the native binary as above, then run from the repository root.

```sh
agent=native-agent/target/release/agentic3d
"$agent" compile_glb < examples/flange.json
```

Use a procedural part with a matching shape of kind `plate`. Its `size` and the part’s `dimensions` must agree in millimetres. Set `round` for a disk. Each bore accepts a single center, a pitch circle or a rectangular grid. The shared [layout code](../portable/geometry/src/plate.rs) checks clearance after beveling and reports the limiting pair when the requested `minWeb` fails. Each plate supports up to 32 holes and 1,024 vertices per layer.

Use `replace` and `edit` to save and revise these shapes, then `render` or `export_glb` to review them. The dedicated `add_plate` helper still needs the full host. Cap triangulation can differ across hosts.

### Native CAD export

From the studio directory, use a fresh project to try the nine-hole flange.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
agent=native-agent/target/release/agentic3d
jq '{scene:.,base:1,label:"Mounting flange"}' examples/flange.json | "$agent" replace -
"$agent" export_cad '{"format":"step"}'
"$agent" export_cad '{"format":"stl","material":"copper","revision":2}'
```

The same MCP tool accepts temporary `changes` and either `time` or a game `replay`. Default poses are at rest. Each result gives an absolute file path when the project root is absolute, plus revision, units, objects, solids and triangles. A material filter selects parts before export. Files contain world coordinates in millimetres, Z up. STL readers need the unit specified manually.

The Rust writer uses shared edges and planar triangular faces for STEP and float32 triangles for binary STL. Use the full host for analytic STEP primitives. The native input limits are 200,000 triangles for STEP and 1,000,000 for STL. STEP readers can require considerable memory.

Vertices within 0.000001 mm are welded per part. Open edges, pinched vertices and zero-volume shells fail export. Connected shells become independent solids, including nested shells. Overlapping parts remain separate. Check intersections, clearances and manufacturing tolerances in CAD before fabrication.

With NumPy and OCP installed, run `python tools/native-cad-check.py` to verify volumes, dimensions, holes and transforms. Add `--allegra` to compare the large STEP assembly against the STL signed volume. The verifier runs the release binary with an empty PATH. Python and OCP are test dependencies only.
