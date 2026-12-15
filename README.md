# Agentic3D Studio

[Drive the coupe, run the crash range and explore Ringside](docs/RANGE.md) · [Rig vehicle models from the SDK](docs/VEHICLE-ART.md) · [Build character anatomy](docs/CHARACTERS.md)

[Project page and playable demos](https://aleksandrejavakhishvili.github.io/agentic3d/) · [Download the preview](https://github.com/AleksandreJavakhishvili/agentic3d/releases/tag/v0.2.0-alpha.1) · [Release notes](docs/RELEASE.md)

Agentic3D is a local 3D creation environment operated by external agents. The CLI, TypeScript SDK and MCP server share one command registry and versioned project store. Review images and models in the browser or [desktop viewer](docs/DESKTOP.md). Two native renderers run independently of third-party 3D applications.

For a short working script, see [Author an assembly](docs/COMPOSE.md) or call `authoring_guide` via CLI, SDK or MCP. [Agent and renderer measurements](benchmarks/cost/README.md) include the comparison scripts.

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

Play [Tidal Crossing](docs/PHYSICS.md#moving-platforms) to test moving colliders. Build the [Moon Orchard physics game](examples/orchard.json) using the packaging steps in the guide. [Authoring and SDK guide](docs/SANDBOX.md) · [Reusable assemblies](docs/PREFABS.md)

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

For a standalone sandbox game, run `npm run desktop:game -- examples/return-trip.json examples/replays/return-trip.json`. See [desktop game packaging](docs/DESKTOP.md).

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
