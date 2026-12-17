# Agentic3D Studio

[Agent game revision benchmark](benchmarks/recovery/README.md) · [Drive the coupe, run the crash range and explore Ringside](docs/RANGE.md) · [Rig vehicle models from the SDK](docs/VEHICLE-ART.md) · [Build character anatomy](docs/CHARACTERS.md)

[Project page and playable demos](https://aleksandrejavakhishvili.github.io/agentic3d/) · [Download the preview](https://github.com/AleksandreJavakhishvili/agentic3d/releases/tag/v0.2.0-alpha.1) · [Release notes](docs/RELEASE.md)

Agentic3D is a local 3D creation environment operated by external agents. The full CLI, TypeScript SDK and MCP server share one command registry and versioned project store. Review images and models in the browser or [desktop viewer](docs/DESKTOP.md). Two native renderers run independently of third-party 3D applications.

For assemblies, [rigid physics and continuous collisions](native-agent/README.md#simulate-without-node), [rigid animation and GLB playback](native-agent/README.md#sample-and-export-motion), [parametric bands, diamond cuts and tori](native-agent/README.md#generate-and-render-jewelry), [CPU rendering](native-agent/README.md#render-a-saved-revision) and [OBJ imports](native-agent/README.md#indexed-assets-and-obj), the [standalone Rust CLI and MCP server](native-agent/README.md) run without Node. On macOS, build with [Metal support](native-agent/README.md#render-with-metal) for GPU stills and lighting studies. For a short working script, see [Author an assembly](docs/COMPOSE.md) or call `authoring_guide` via CLI, SDK or MCP. [Agent and renderer measurements](benchmarks/cost/README.md) include the comparison scripts.

## Agentic3D vs Blender

[Watch the paired animations and compare portraits](https://aleksandrejavakhishvili.github.io/agentic3d/#compare)

Agentic3D did best on a targeted motion edit. Blender used fewer tokens for the robot revision, and both blind AI reviewers preferred its boxer portrait overall. The songbird and rover rows each average two pairs. Each other row covers one pair of fresh agents given the same creative brief with tool-specific launch instructions.

| Task | Agentic3D time · tokens | Blender 4.5.3 time · tokens | What happened |
|---|---:|---:|---|
| [Soften a conductor’s second beat](benchmarks/encore/gesture/README.md) | **56.34 s · 109,931** | 121.83 s · 193,028 | Both hit 54%. Agentic3D changed two metal finishes on first delivery. Blender preserved them. |
| [Revise a robot squat](benchmarks/sway/reduction/README.md) | 74.18 s · 149,373 | **73.31 s · 85,267** | Both passed with zero sampled foot drift and a 0.061 mm peak joint gap. |
| [Model and render two boxers](benchmarks/faceoff/README.md) | 625.21 s · 1,792,534 | **587.86 s · 1,166,686** | Reviewers favored Blender’s anatomy and lighting, and Agentic3D’s glove construction and composition. |
| [Create and revise a toy songbird](benchmarks/songbird/README.md) | 129.29 s · 227,666 | 155.84 s · 232,853 | Both blind reviewers preferred Blender at both stages. Agentic3D used 22% more uncached input and finished sooner in both pairs. |
| [Build and repaint a moon rover](benchmarks/rover/README.md) | 103.50 s · 230,989 | 137.81 s · 178,408 | Both reviewers preferred Blender in both pairs. Agentic3D finished sooner and used 29.5% more tokens overall. |

Times include the artists’ own checks. Total tokens include cached input and don’t establish billed cost. The conductor trial gave Agentic3D a native scene and a dedicated edit command, while Blender received a baked animation. The video includes a later material correction outside the timing. In separate character studies the reviewers preferred [Blender on the first brief](benchmarks/encore/README.md) and [Agentic3D on the repeat](benchmarks/encore/repeat/README.md).

### Native agent discovery

In an [animation recovery test](benchmarks/retake/README.md), eight agents rebuilt missing exports and revised a character on a newer camera draft. Saving bundle settings in Rust reduced median total tokens by 36.6% against the previous build. Both builds reproduced the same PNGs and animated GLBs.

In a [game handoff](benchmarks/handoff/README.md), all eight agents recovered a lost export and revised the latest draft. Compared with the previous Rust host, median studio calls fell from 10 to 7 and median total tokens from 150,097 to 117,033. Four agents tested each build on the same game.

For large projects already on disk, enable the optional [Rust project library](native-agent/README.md#start-from-a-saved-project). An agent can inspect a material and import a pinned copy with its first edit. A [scripted desk lamp import](benchmarks/cost/README.md#saved-project-import) used 1,043 serialized MCP tokens versus 80,590 for sending the edited scene inline. In [fresh CLI trials](benchmarks/catalog/README.md#import-a-lamp-from-disk), agents could already stream local files. The library pair used 0.2% more total model tokens than the shell pair.

Use `agentic3d mcp --compact` for [on-demand argument schemas](native-agent/README.md#load-argument-details-on-demand). Three [scripted revisions](benchmarks/cost/README.md#tool-listing-plus-revision) used 22,821 serialized tokens with complete listings, 8,677 with compact listings and 4,005 with [indexed MCP](native-agent/README.md#index-all-commands), including schema lookups. Indexed mode groups operations under one client permission. In [four fresh CLI trials](benchmarks/catalog/README.md#compact-discovery-with-all-tools-available) on one character edit, the compact pair used 7.5% fewer total model tokens and took 7.8% longer. All four produced identical assets and passed undo checks.

In [eight more fresh sessions](benchmarks/catalog/README.md#copy-a-shared-material-in-one-edit), agents recoloring one lamp part or pendant stone used one inspection with the new local material copy operation and two on the previous Rust build. Total tokens fell 8.7%. All eight passed regeneration and undo checks.

### Rendering the same scene

| Warm render including PNG | Agentic3D | Blender Cycles |
|---|---:|---:|
| Apple Metal | **0.222 s** | 2.010 s |
| CPU | 8.485 s | **4.652 s** |

[Three-run medians on Apple M5 Max](benchmarks/cost/README.md#ringside-renderer-control) for the same 265,676 triangles, camera and lights at 960 × 600 and 64 samples per pixel. Startup and scene translation are excluded. The renderers use different shading, color and denoising pipelines. These timings don’t establish equal image quality.

## Agentic3D vs Sculta

Choose Agentic3D when an agent needs to carry a project from modeling through [camera and light export](docs/SHOT.md), [animation checks](docs/CHARACTERS.md), [physics replay](docs/PHYSICS.md) and [offline games](docs/SANDBOX.md). The runtime uses native Rust and WebAssembly for simulation kernels. The full host still uses TypeScript for its CLI, MCP server, SDK and parts of the simulation loop. The standalone Rust host covers a growing subset of these tools.

[Sculta](https://github.com/wrong-nebula/sculta#features) is a strong choice for a compact Rust modeling tool with semantic edge selectors, manifold booleans and dimensioned SVG drawings. Agentic3D offers [procedural shapes and mesh operations](docs/MODELING.md) and STEP export for supported solids. We haven’t demonstrated equivalent CAD coverage.

### Native Rust export

One paired test on an Apple M5 Max exported 512 named boxes. The [tested Rust build](https://github.com/AleksandreJavakhishvili/agentic3d/tree/adf4c7f/native-agent) supports drilled plates, animation, CPU rendering and versioned assembly edits. Inline export leaves SQLite unopened. The Node source server loads the full command registry. Sculta returns more diagnostics. All three passed the same geometry checks.

| Median | Agentic3D Rust | Agentic3D Node source | Sculta |
|---|---:|---:|---:|
| Cold start + export | 3.48 ms | 287.95 ms | 9.19 ms |
| Running server + export | 0.93 ms | 1.94 ms | 5.55 ms |
| Cold peak RSS | 4.05 MiB | 160.05 MiB | 9.77 MiB |
| GLB size | 57,916 bytes | 40,524 bytes | 133,968 bytes |

[Measurements and reproduction steps](docs/COMPARISON.md#native-assembly-export). These results cover inline box export only. The two Agentic3D hosts load different features. For procedural modeling, [export the editable flange without Node](native-agent/README.md#drill-a-plate) or use the [full host’s plate helper](docs/MODELING.md#perforated-plates).

### Earlier full Node source measurements

Both servers exported the same 512 named boxes on an Apple M5 Max during concurrent development activity. Both passed checks for scale, placement, winding and faces. Each timing shows the medians from two runs. Lower values are better.

| Metric | Agentic3D | Sculta | Lower result |
|---|---:|---:|---|
| Cold start + GLB export | 410.06 / 421.91 ms | **13.01 / 13.10 ms** | Sculta |
| Running server + GLB export | **2.88 / 2.97 ms** | 7.89 / 7.94 ms | Agentic3D |
| GLB file size | **40,524 bytes** | 133,968 bytes | Agentic3D |
| Median peak RSS, cold process | 160.0 MiB | **9.8 MiB** | Sculta |
| MCP discovery, o200k_base | 1,750 tokens (5 tools) | 1,129 tokens (4 tools) | Sculta’s listing was shorter |

Agentic3D exported 2.67–2.74× faster with the servers running at 512 boxes and wrote a 69.8% smaller file. Sculta won the 8-box warm test. The 64-box ordering varied. Agentic3D won both warm runs at 256 and 512 boxes. Sculta returned more diagnostics per export. Agentic3D’s compact tool selection includes a schema lookup helper. Discovery counts measure the serialized listing, not model completions. [Reproduce the comparison and inspect the raw results](docs/COMPARISON.md).

### What remains untested

[Sculta’s own Blender 5.3 study](https://github.com/wrong-nebula/sculta/tree/bdf85539a2b458ba50e2acd92ec8a15d3bbc048b#benchmarks) reports 84,551 completion tokens for Sculta versus 294,661 for Blender and 95.5% versus 79.1% pass by attempt three across 67 paired trials. Agentic3D hasn’t run that suite. We also lack a matched installation-size measurement. Comparing a single Rust binary with a full studio installation would omit dependencies.

## Drone Park

Run `npm run drone` to build the offline quadcopter trainer, Motion Lab and a 100-case weather comparison. [Controls, flight replay and simulation commands](docs/DRONES.md).

The offline files run in a WebGL 2 and WebAssembly browser. The engine targets Linux, Windows and macOS. Flight physics runs on the CPU. NVIDIA graphics can be used through the browser graphics driver. Press T in Drone Park to inspect the reported adapter. See [platform checks](docs/PORTABLE.md#platform-checks) for verification coverage.

## Diamond Lab

[Build Diamond Live and the portable Rust core](docs/PORTABLE.md) for interactive offline ray maps and accelerated cut screening.

Run `npm run diamond` to compare loose cuts and mounted stones under rotating lights. [Screen and render designs with agents](docs/DIAMOND-LAB.md).

## Play a physics game

[Compare game replays](docs/SANDBOX.md#compare-game-replays) on native physics and Rapier. Check the first differing rule decision, scoring tick and peak position error with `compare_game`. Tune a [slider](docs/PHYSICS.md#tune-a-velocity-slider) or [hinge](docs/PHYSICS.md#tune-a-velocity-hinge) against motion equations, attachment limits and replay outcomes.

[Find a jump window](docs/SANDBOX.md#find-an-action-window) with `time_action`. Give the agent a movement recording and a range of ticks to try, then replay the selected press offline.

[Tempo](docs/SANDBOX.md#play-tempo) uses native contact impulses to score three strikes. The middle pad requires a soft return. Replay the [winning inputs](examples/replays/tempo.json), inspect the timing with `trace_game` or package an offline game.

Build [Sky Chimes](docs/SANDBOX.md#jump-from-a-cloth-surface) with `node --import tsx benchmarks/cloth/game.ts`. Open `../Sky Chimes.html` to jump off a simulated sheet, collect crystals and watch the winning replay.

Run `node --import tsx examples/package-updraft.ts` from the studio directory. Open `../Updraft.html` offline and tap Space at each green beacon to steer the balloon vertically. The [scene and replay](examples/updraft.ts) combine [sustained forces](docs/PHYSICS.md#sustained-forces) with game rules.

Plan and drive a route through [Tide Gardens](docs/SANDBOX.md#plan-and-drive-a-route) with `navigate_game`, then package the returned inputs for offline play.

Run a [sensor-driven controller](docs/SANDBOX.md#steer-from-live-measurements) using live collider distances and replay its inputs offline.

Try [Prism Lock](docs/SANDBOX.md#change-collisions-during-play) to switch collision layers at runtime and inspect the exact tick when a barrier becomes passable.

Play [Lantern Run](docs/SANDBOX.md#follow-a-moving-object) to follow a rolling pearl across a long course and verify the framing at every tick.

Try [Orbit Arcade](docs/SANDBOX.md#animated-gameplay-and-lighting) for moving sensors, animated lighting and a winning replay you can take over.

Try [Harbor Shift](docs/SANDBOX.md#reroute-around-moving-obstacles) to combine detours around moving bodies with pauses for a clear crossing.

Use [timed navigation](docs/SANDBOX.md#time-a-route-through-moving-gates) to find pauses before moving gates and replay the tested route.

In [Skywell](examples/skywell.json), agents can [stop on a landing and inspect the supporting triangle](native-agent/README.md#stop-on-a-landing). In [Beacon Steps](examples/beacon-steps.json), agents can [find a winning jump across four physics resolutions](native-agent/README.md#walk-and-search-for-a-jump). Use [Signal Run](examples/signal-run.json) to [pause a Rust replay when the disc exits a pad](native-agent/README.md#inspect-a-shape-sensor). Play [Tidal Crossing](docs/PHYSICS.md#moving-platforms) to test moving colliders. Build the [Moon Orchard physics game](examples/orchard.json) using the packaging steps in the guide. [Authoring and SDK guide](docs/SANDBOX.md) · [Reusable assemblies](docs/PREFABS.md)

Check for occlusion and framing problems across a recording with [audit_game](docs/SANDBOX.md#check-visibility-across-a-replay). Inspect a replay tick with [observe_game](docs/SANDBOX.md#inspect-the-game-camera). It returns the game camera image, object mask, visibility metrics and an offline click-to-inspect page.

## Play Sunskip

Build the offline flight game with `npm run sunskip` from the repository root. See [game controls and authoring](docs/GAME.md).

## Start here

After setup, run `npm run dev` from the repository root and open [the local viewer](http://127.0.0.1:4173). The desktop app reads the project directory configured at build time. **Live 3D** follows saved revisions. **Renders** switches between temporary variants. **Lighting** displays individual panels and the command to reproduce their settings. Use **Compare** and A/B to compare renders. **Scene** exports JSON or a [GLB with the selected camera and lights](docs/SHOT.md). See the [MCP export comparison](docs/COMPARISON.md) for timings.

For a fresh checkout, use Node 24 with npm and stable Rust. Run `npm ci`, `rustup target add wasm32-unknown-unknown` and `npm run rigid:build` to build the native and offline game physics kernels. The native CPU renderer needs a C++20 compiler on PATH. The Metal backend needs an Apple silicon Mac with Swift and hardware ray tracing. Rendering compiles the selected host on first use. The game packager uses Vite. Chrome is used for browser verification. For video, install ffmpeg with libx264 and ffprobe. CAD export uses Python 3.11 and OpenCascade.

```sh
uv venv --python 3.11 ../.venv
uv pip install --python ../.venv/bin/python -r requirements.txt
npm run build
npm run verify
npm run study
npm run dev
```

[Harbor Porter](native-agent/README.md#ride-and-push-a-crate) combines a walking character, an animated ferry and a dynamic crate. Ride to the pier and push the cargo to the mint dock. The same input recording runs in the native Rust host and the offline WebAssembly player.

To play Cargo Push directly in a native Rust window, run `cargo run --release --locked --manifest-path native-agent/Cargo.toml --features desktop -- play examples/cargo-push.json`. Hold the right arrow to dock the crate. See [native desktop](docs/DESKTOP.md#native-rust-player) for supported games and macOS packaging. The optional [GPU viewport](docs/DESKTOP.md#gpu-rendering) supports instanced meshes, shadow mapping and 4× MSAA. The [CPU/GPU comparison](docs/DESKTOP.md#reproduce-the-viewport-comparison) includes timings and image differences.

Agents can [find a reliable action tick](native-agent/README.md#find-a-reliable-action-tick) across body masses and solver settings in one Rust call. In a [Glide Relay benchmark](benchmarks/cost/README.md#action-timing-search), 84 simulations took 76.7 ms through the CLI and 299.8 ms through the SDK on an Apple M5 Max. Both chose the same winning tick.

Players can [record inputs, rewind and branch](docs/DESKTOP.md#record-and-rewind-a-game) in desktop and offline browser games. Agents can [inspect gameplay in one Rust replay](native-agent/README.md#inspect-gameplay-in-one-pass), watch individual parts and stop on a contact or rule decision. In a [three-game benchmark](benchmarks/cost/README.md#native-replay-observations), collecting six observations per game took 3 calls and 8,289 serialized MCP tokens versus 18 calls and 29,033 tokens with repeated replays. These counts exclude model reasoning and tool discovery.

[Package a standalone offline HTML game](docs/DESKTOP.md#offline-rust-games-in-the-browser) with the same Rust physics, rules and GPU shader as desktop. WebGPU runs automatically on compatible hardware with CPU fallback. The browser needs WebAssembly and a keyboard. Agents can [require a winning replay and review the result through MCP](native-agent/README.md#export-a-playable-game-through-mcp).

For the full Electron sandbox host, run `npm run desktop:game -- examples/return-trip.json examples/replays/return-trip.json`. See [desktop game packaging](docs/DESKTOP.md).

For desktop builds, ensure the Electron binary has been downloaded with `node node_modules/electron/install.js` if npm skipped its install script. Run `npm run desktop` and `npm run desktop:test`. This local build is ad hoc signed. See [desktop details](docs/DESKTOP.md).

## Agent access

For one-shot procedural modeling, run `npm run -s brief -- examples/make.ts` and include stdout in the artist's initial instructions. This prints an executable [Compose starter](docs/COMPOSE.md) with imports relative to the requested script, without touching the target file.

Give an MCP stdio client the following configuration with your absolute directory. The silent flag reserves stdout for protocol messages.

```json
{
  "mcpServers": {
    "agentic3d": {
      "command": "npm",
      "args": ["--prefix", "/absolute/path/to/studio", "run", "-s", "mcp"]
    }
  }
}
```

For a smaller discovery response append `"--", "--compact"` to the MCP args array. Large object and array fields then advertise a lookup hint. Request the exact material fields with `describe_input` and `{"command":"render","path":"changes.materials.*"}`. Add `"full":true` to expand all nested fields. Every call still runs the complete command validator. Clients that need every property up front can keep the default configuration.

To restrict which tools the server registers, append `"--", "--compact", "--tools", "inspect,edit,render"` to the original args array. This selection still allows editing the project. With compact mode the server also exposes `describe_input` for the selected names. Omit `--compact` to keep their full schemas. Restart the server to change the selection.

Use focused CLI discovery to keep tool output short.

```sh
npm run -s x -- --compact help
npm run -s x -- --compact help render
npm run -s x -- --compact help render 'changes.materials.*'
npm run -s x -- --compact inspect
```

A star selects an array item or named map value. Quote paths containing stars. For ordinary commands `--compact` removes JSON indentation only. Omit the flag for a complete command schema or run `npm run -s x help` for all schemas. The [discovery benchmark](benchmarks/cost/README.md#discovery-token-counts) measures the response sizes.

The SDK runs in Node via tsx. Call `describeInput({command:'render',path:'changes.materials.*'})` from the SDK for the same lookup. See [the color study](examples/study.ts) for a complete program.

```ts
import { openStudio } from './src/sdk.js'

const studio = openStudio()
try {
  const { revision } = await studio.call('inspect', {})
  const trial = await studio.call('render', {
    revision, label: 'Blue', samples: 96,
    changes: { materials: { stone: { color: '#bce4ff' } } },
  })
  console.log(trial.png, trial.metrics)
} finally {
  studio.close()
}
```

The default workspace is `.local`. Set AGENTIC3D_HOME to the same absolute directory in every participating process before launch. Set PORT to change the browser port. Server and desktop builds need a restart after source changes.

## Examples and documentation

- [Agent guide](AGENTS.md), [goal](docs/GOAL.md), [plan](docs/PLAN.md), [verification](docs/STATUS.md), [architecture](docs/ARCHITECTURE.md)
- [Procedural modeling](docs/MODELING.md), [Loop subdivision](docs/MODELING.md#loop-subdivision), [mesh fusion](docs/MODELING.md#mesh-fusion), [surface gaps](docs/MODELING.md#measure-the-gap-between-surfaces), [motion audits](docs/MODELING.md#audit-gaps-during-motion), [blended sea fan](examples/coral.json), [openwork pendant](examples/openwork.json), [OBJ assets](docs/ASSETS.md), [STEP and STL](docs/CAD.md)
- [Lighting optimization](docs/LIGHTING.md), [Metal host](docs/METAL.md), [render benchmarks](docs/BENCHMARK.md), [blind image review](docs/REVISIONS.md#compare-saved-images)
- [Keyframes](docs/ANIMATION.md), [rigid bodies](docs/PHYSICS.md), [cloth contact](docs/PHYSICS.md#cloth-and-rigid-contact), [native and Rapier comparison](docs/PHYSICS-BENCHMARK.md), [video](docs/MOVIE.md), [standalone games](docs/GAME.md)

Run `npm run showcase` to produce five standalone HTML games, a modeled tea set, and three videos in `release/Showcase` using a temporary project. Run `npm run study` against the ring to produce six images. The original [Majestic Allegra listing](https://majestic-ny.com/products/allegra-eternity-band) informed the estimated ring proportions. The example is a visualization with approximate materials and individually modeled pieces. It has no manufacturing tolerance or stone certification.

[Faceoff](benchmarks/faceoff/README.md) compares two fresh agents creating both boxers from the same brief, including blind reviews, time and tokens.

[One-shot character comparison](benchmarks/pip/README.md) pairs independent Codex builds from one red panda courier brief.

Add `"select":["/exposure","/lights/key/power"]` to `inspect`, `edit`, `replace` or `restore` to receive just those values and revision metadata. See [revision review](docs/REVISIONS.md) for selection, field diffs, conflict detection and the read-only history panel.

## Project website

Run `npm run site` to compile the shared core and package Drone Park and Return Trip with the static page in `release/site`. Run `node tools/site-test.mjs` with Chrome installed to check the local page offline, including the gallery and winning replay. Pass a deployed URL to the same command to check the public copy.
