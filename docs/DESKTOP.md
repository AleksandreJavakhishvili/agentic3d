# Agentic3D for macOS, Windows and Linux

## Native Rust player

Build the optional windowed player with Rust and a C++20 compiler. No Node, Electron or browser is required. Run these commands from the repository root in a graphical session. Use the .exe suffix on Windows. Linux uses X11. The macOS arm64 window and keyboard have been tested locally.

```sh
cargo build --locked --release --manifest-path native-agent/Cargo.toml --features desktop
native-agent/target/release/agentic3d play examples/cargo-push.json
```

Hold the right arrow to push the crate into the dock. Arrow keys or WASD move, Space sends an action, P pauses, R restarts and Escape closes the game. On macOS, use P before switching apps. The simulation uses the scene's fixed timestep and caps accumulated time after a display stall.

For a timing game, run `native-agent/target/release/agentic3d play examples/glide-relay.json`. Tap Space to climb through both rings. Each new press fires a 100 ms thrust pulse. Try tapping 0.6 and 4 seconds after starting. R restarts the flight. To watch the winning run append `examples/replays/glide-relay.json` to the command.

Run `native-agent/target/release/agentic3d play examples/lantern-run.json` to roll the pearl between lanes and collect four lanterns. The camera follows along X. Append `examples/replays/lantern-run.json` for the winning route.

Run `native-agent/target/release/agentic3d play examples/prism-lock.json` to try [collision layers](../native-agent/README.md#change-collision-layers-during-play). Hold Right and tap Space while pressing against each colored barrier. Release Space between barriers. Reach the gold star to finish.

Run `native-agent/target/release/agentic3d play examples/tempo.json` to play [Tempo](SANDBOX.md#play-tempo). Accelerate right to hit mint, reverse and release Left at the gold line to coast into amber, then steer up. The pads respond to measured impact speed. Append `examples/replays/tempo.json` to watch the winning route.

Run `native-agent/target/release/agentic3d play examples/tide-dial.json` to [ride a rotating deck](../native-agent/README.md#ride-a-moving-platform). Hold Up and press Space as the arrow points toward the gem.

Run `native-agent/target/release/agentic3d play examples/skywell.json` for a [mesh landing](../native-agent/README.md#stop-on-a-landing). Move right up the ramp and press Space on the amber stripes to jump the gap.

Run `native-agent/target/release/agentic3d play examples/beacon-steps.json` to play Beacon Steps. Hold Right and press Space on the yellow stripes. Agents can [search for successful jump timings](../native-agent/README.md#walk-and-search-for-a-jump).

Play Signal Run with `native-agent/target/release/agentic3d play examples/signal-run.json`. Steer with the arrow keys or WASD to collect three pads while avoiding the coral strips. Agents can [inspect the exact exit substep](../native-agent/README.md#inspect-a-shape-sensor).

Run `native-agent/target/release/agentic3d play examples/orchard.json` for [Moon Orchard](../native-agent/README.md#disable-and-resume-a-rigid-body). Use the arrow keys, collect the upper-left sun to open the gate and press Space to jump the red rail. Append `examples/replays/orchard.json` for a complete run.

Pass a recording to play it in the window and close on completion. An optional final argument saves the last frame to a new PNG. The process prints the same outcome, event log and final positions as [headless replay](../native-agent/README.md#replay-a-game-without-node).

```sh
native-agent/target/release/agentic3d play examples/cargo-push.json examples/replays/cargo-push.json cargo-win.png
```

### Record and rewind a game

In live play, press **T** to save the inputs through the current tick. Desktop writes a fresh `recordings/game-*/inputs.json` under `AGENTIC3D_HOME` and shows the path in the window title. The browser downloads JSON. Press **Backspace** to rewind about one second and pause, then **P** to take control. The first new simulation tick replaces the future. Reset clears the live recording.

On desktop, use `--record FILE` immediately after `play` to save on exit to a new path. This works for live games and for recording just the consumed portion of a supplied route. File playback remains automatic and closes at the end. The following records the 637 ticks up to the Moon Orchard win and checks the saved route headlessly.

```sh
agent=native-agent/target/release/agentic3d
"$agent" play --record played.json examples/orchard.json examples/replays/orchard.json
jq --slurpfile scene examples/orchard.json '. + {scene:$scene[0]}' played.json | "$agent" replay_game -
```

In the browser, drop a recording JSON file on the game to load it and pause at the last played tick. Use **[** and **]** to seek one second, or hold **Shift** for one tick. An agent can call `window.agentic3d.seek(143)`, inspect the resulting report and call `window.agentic3d.recording()` to retrieve that prefix. `window.agentic3d.recordedTicks` includes the remaining future until play branches. Seek reconstructs the simulation from the start, so long seeks can take time. Invalid inputs or out-of-range seeks preserve the current session.

Recordings contain inputs only. Keep the matching scene or revision and any temporary changes. Equal controls are grouped into runs of up to 600 ticks. Live play continues beyond the 10,000-tick recording limit. Saving past the limit reports an error so a partial recording cannot be mistaken for a full one. Rewind into the retained interval to save a prefix. Replay and seek use the native simulation work limits, which can restrict long runs in dense scenes.

To create a local macOS app with a bundled scene, install jq and use a new output path. The script builds the player, checks one idle tick and signs the bundle locally. This build is ad hoc signed and has no notarization.

```sh
tools/package-native-game.sh examples/cargo-push.json "Cargo Push.app"
open "Cargo Push.app"
```

To play a [saved game revision](../native-agent/README.md#save-a-game-and-replay-a-revision), keep the same `AGENTIC3D_HOME` and run `native-agent/target/release/agentic3d play --revision 2`. Recording and capture arguments work as for a scene file. On macOS, `tools/package-native-game.sh --gpu --revision 2 "Lantern Run.app"` copies the selected scene into the app. The packaged game runs independently of the database. Later edits leave the package unchanged.

The player supports the same rigid sandbox subset as `replay_game`. The default desktop build uses a 960 × 640 CPU rasterizer, the authored orthographic camera and opaque preview shading. Use the offline renderer for area light shapes, glass transmission and depth of field. The preview accepts up to 500,000 triangles and one million instanced vertices. Run `cargo test --locked --manifest-path native-agent/Cargo.toml --features desktop` for display-independent depth, movement, restart and replay tests.

### Lighting the game

Both native renderers approximate each scene light as a directional source aimed from its position at its target. The strongest active light casts shadows. Equal powers resolve by name in ascending order. Up to 32 active lights contribute diffuse color and specular highlights. The preview scales intensity by the square root of (power ÷ 4000), capped at 3. When the sum of peak RGB intensities exceeds 2, the preview scales all lights together to that budget. Both paths smoothly compress highlights above 0.5 in linear color. A scene with an empty lights object gets a default white light. Set all powers to zero for ambient illumination alone.

To try a blue fill on the shadow side of the crate, add this entry alongside the existing key in the lights object of a copy of Cargo Push.

```json
{ "fill": { "position": [50, 30, 100], "power": 2500, "size": 50, "color": "#0000ff" } }
```

### GPU rendering

Build with `gpu` to include both wgpu and the CPU renderer. The player prints its selected backend to stderr. In automatic mode the player tries hardware graphics and falls back to CPU on initialization failure. Set `AGENTIC3D_VIEWPORT=cpu` to force software rendering, or `AGENTIC3D_VIEWPORT=gpu` to require a hardware adapter and fail if unavailable.

```sh
cargo build --release --locked --manifest-path native-agent/Cargo.toml --features gpu
AGENTIC3D_VIEWPORT=gpu native-agent/target/release/agentic3d play examples/cargo-push.json
# Local macOS app with both renderers
tools/package-native-game.sh --gpu examples/cargo-push.json "Cargo Push GPU.app"
```

Both paths use the same simulation, camera basis, geometry and hierarchical poses. The GPU stores each indexed mesh once, groups instances by mesh, and draws one batch per mesh in each pass. It uses a directional shadow map, per-pixel lighting and 4× MSAA. Device loss during gameplay still requires restarting the player.

#### Direct presentation

A GPU build defaults to `AGENTIC3D_PRESENT=auto`. On compatible BGRA surfaces the player resolves the antialiased image into the window and copies the two HUD strips from a GPU buffer. Only changes to the score, game status or pause state require refreshing that buffer. At 960 × 640, this avoids reading 2,457,600 bytes back to the CPU each frame. Asking for a PNG reads back the final frame once.

Set `AGENTIC3D_PRESENT=direct` to require this path. If the surface cannot accept the HUD copies, automatic mode uses the GPU renderer with a CPU pixel buffer. Set `AGENTIC3D_PRESENT=readback` to select that fallback explicitly. These settings control presentation independently of the renderer. In a direct session the player reports the number of presented frames and HUD uploads to stderr on exit.

On a machine with a graphical session and compatible GPU, run the following test to open three replays. It requires matching outcomes, byte-identical PNGs from both GPU presentation paths and no frame readback when capture is omitted.

```sh
cargo test --locked --manifest-path native-agent/Cargo.toml --features gpu --test stdio direct_window_replay -- --ignored
```

The direct path and fallback were tested on macOS arm64 using Metal. Direct presentation has yet to be verified on Windows and Linux.

#### Reproduce the viewport comparison

```sh
cargo test --release --locked --manifest-path native-agent/Cargo.toml --features gpu --bin agentic3d compare_viewports -- --ignored --nocapture
```

The hardware test runs Cargo Push and a second version with the blue fill above and 96 decorative spheres (276,480 extra triangles). It requires a hardware adapter even when the default player would fall back. Both renderers draw the same 34 poses from tick 0 to 165 in five-tick steps. After the first frame, the test alternates draw order and reports median milliseconds for 33 draws per renderer. Timings include transform preparation, rendering and GPU readback. They exclude startup, physics, HUD, capture and window presentation. The test also compares every foreground pixel and checks the win.

One local release run before highlight compression, at 960 × 640 on Apple M5 Max with Metal produced the following results.

| Scene | CPU median | GPU median | Worst frame mean absolute RGB difference (0–255) |
|---|---:|---:|---:|
| Cargo Push | 6.586 ms | 1.413 ms | 0.884 |
| Cargo Push with 96 spheres and blue fill | 31.923 ms | 4.019 ms | 2.803 |

Visual differences are expected at silhouettes, highlights and shadow edges. These figures describe this viewport on this machine. Other adapters, scenes and end-to-end game performance need separate measurements.

## Package a standalone game with Electron

Install Node 24 and stable Rust on the target host. Run `npm ci` and `node node_modules/electron/install.js` to install dependencies and the matching Electron binary. Run `rustup target add wasm32-unknown-unknown` once. A sandbox scene and optional input recording produce an offline app. For a reproducible example, run

```sh
npm run desktop:game -- examples/return-trip.json examples/replays/return-trip.json
node tools/desktop-game-test.mjs
```

The builder replaces `release/Agentic3D Game-<platform>-<arch>` and prints the path to launch. Keep the whole output folder together. The test expects a winning recording and a graphical session. The build uses local Electron and ad hoc signing on macOS. There is no notarization or installer.

The app embeds an evaluated scene. The main process owns a game session and accepts only start, validated controls, snapshot and free requests from the local main frame. The sandboxed game window draws frames, handles audio and collects input. It has no Node integration or workspace access. No viewer server is started. The synchronous bridge incurs one round trip per tick and another per displayed snapshot. Large deformable scenes still need performance testing.

The [physics backend](PHYSICS-COVERAGE.md) follows the scene. Eligible Rust kernels load from the app resources on demand. Return Trip exercises the Rust joint solver. Add the output directory and `--native` to the test command to require the native addon. Run `TEST_DESKTOP=1 TEST_CHROME=1 node --import tsx --test tests/rigid-rust.test.ts` after building to verify the 65-body fixture in a temporary package. This checks the host process loaded the native addon and compares the winning outcome with Node and Chrome. The Chrome game embeds WebAssembly. The desktop job in [Simulation](../.github/workflows/simulation.yml) runs the packaged replay on macOS, Windows and Ubuntu with Xvfb on Linux. The Linux test allows SwiftShader fallback with `TEST_SOFTWARE_GL=1` for the bundled offline fixture only. These checks cover game behavior and native addon loading. GPU performance requires a hardware run.

## Build and verify the viewer

Run these commands from `studio/` on the target host with Node.js 24 or later, the local npm dependencies and a matching Electron runtime installed. Initialize a project with the CLI or `npm run dev` before launching the viewer.

```sh
npm run desktop
npm run desktop:test
```

The first command builds the browser viewer and packages the desktop app. To reuse an existing `dist/`, run `node tools/desktop.mjs` instead. The builder bundles the shared server with Vite in a temporary directory and packages it alongside the viewer and Electron entry point. It uses `node_modules/electron/dist` offline and replaces the output directory for the current platform and Node architecture.

The Playwright smoke test launches the packaged executable, checks the project and a saved image when available, opens Live 3D, reports the WebGL renderer, checks isolation and HTTP restrictions, and verifies shutdown. It requires a graphical session and hardware WebGL 2. On Linux, run as a regular user on a desktop that supports Chromium sandboxing.

If the test reports a missing workspace, run `npm run -s x inspect` with the same `AGENTIC3D_HOME` to initialize it. The packaged viewer reads an existing database. If Live 3D reports an HTTP 500 scene request after an engine upgrade, run `npm run desktop` from the checkout that wrote the project and retry. The packaged app includes its own scene reader. Rebuilding the browser assets alone leaves that reader unchanged.

## Launch

Run the command for your host from `studio/`. The examples use Apple Silicon and x64 PCs. Replace the architecture suffix with the one printed by `node -p process.arch` if different.

| Host                 | Command                                             |
| -------------------- | --------------------------------------------------- |
| macOS                | `open release/Agentic3D-darwin-arm64/Agentic3D.app` |
| Windows (PowerShell) | `.\release\Agentic3D-win32-x64\Agentic3D.exe`       |
| Linux                | `./release/Agentic3D-linux-x64/Agentic3D`           |

Keep the entire release folder together on Windows and Linux. These are local builds without installer or distribution signing. On macOS the builder applies and verifies an ad hoc signature. The app has no Developer ID signature or notarization.

Choose **Live 3D** to orbit the scene. When renders exist, the viewer opens on a saved still. Live 3D uses the same Three.js WebGL 2 viewport as the browser. Electron uses normal Chromium hardware acceleration and respects driver compatibility checks.

## Project selection

By default the app remembers the absolute path to this checkout's `.local` directory at build time. It reads `studio.sqlite` and the matching images under `renders/` in place. Edits from the existing tools appear through the viewer's regular polling. No project data is copied into the app.

Set `AGENTIC3D_HOME` at build time to remember a different directory. To override it for one launch, run the executable directly with the path to an existing project directory.

```sh
AGENTIC3D_HOME="$HOME/my-project" release/Agentic3D-darwin-arm64/Agentic3D.app/Contents/MacOS/Agentic3D
```

On Linux use the same environment variable with the Linux executable. In PowerShell 7.4 or later, pass the override to the child process with

```powershell
Start-Process .\release\Agentic3D-win32-x64\Agentic3D.exe -Environment @{ AGENTIC3D_HOME = 'C:\Projects\My Scene' }
```

If the checkout moves, rebuild or use the override. The desktop app opens SQLite read-only. Development still uses port 4173 by default and honors `PORT`.

## Viewer runtime boundaries

The main process starts the shared GET-only HTTP server on a random port bound to `127.0.0.1`. Closing the last window quits the app and stops the server. Other processes on this computer can read the viewer endpoints while it runs. The renderer uses a temporary session, Chromium sandboxing, context isolation and no Node integration or preload bridge. Requests are limited to the viewer origin and local data and blob URLs. New windows, page navigation and permission requests are denied. The app runs without Blender, an agent, an installer or a background service.

## Offline Rust games in the browser

From the repository root, build the CLI with desktop support and the matching WebAssembly player. The last command writes a new file and refuses to overwrite an existing one.

```sh
rustup target add wasm32-unknown-unknown
cargo build --locked --manifest-path native-agent/Cargo.toml --features desktop
cargo build --locked --manifest-path native-agent/Cargo.toml --release --target wasm32-unknown-unknown --example web_player
native-agent/target/debug/agentic3d package_web examples/orchard.json native-agent/target/wasm32-unknown-unknown/release/examples/web_player.wasm orchard.html
```

Open the HTML directly. Move with arrows or WASD, use Space for actions, P to pause or resume, R to restart. Losing focus pauses play. Substitute `--revision ID` for the JSON path to embed a saved game. Use the trusted player built from the same checkout. Packaging embeds executable WASM, scene data and input/display JavaScript. The file needs no server, Node, TypeScript runtime or external assets.

The native rigid game subset shares simulation, camera, rules, HUD and the 960 × 640 viewport with desktop. Compatible browsers use WebGPU automatically. The desktop and browser GPU paths use the same WGSL shader and Rust code for lighting, indexed geometry, instance transforms and visible draw ranges. They render a 512 × 512 key shadow map and use 4× MSAA. The browser uploads mesh data once, updates instance and camera buffers on each draw and refreshes the HUD only when it changes.

Check `window.agentic3d.renderer` for `webgpu` or `cpu`. Add `?renderer=cpu` to the file URL to force software rendering. If hardware initialization fails or the device is lost, the player switches to CPU rendering without resetting the Rust game. The agent preview PNG uses the CPU path. GPU highlights, shadow filtering and edge coverage can differ. The player requires a keyboard. Keep using the sandbox exporter for other game types.

For automated review, call `window.agentic3d.report()` or `window.agentic3d.replay(inputs)` in the page. Replay starts at tick zero, pauses on the resulting frame and returns the Rust report. Supply the inputs array from a recording. Each run accepts x and y in [-1,1], 1–600 ticks and optional boolean action, up to 10,000 total ticks. Invalid recordings leave the current session intact.

For headless CLI and MCP packaging, [configure the Rust exporter](../native-agent/README.md#export-a-playable-game-through-mcp).

After the builds above and `npm ci`, run `node tools/web-player-parity.mjs` with Chrome installed. It forces CPU rendering and opens nine local files offline, checks events, scores and terminal ticks against the native CLI, compares each body center within 0.000001 mm and exercises reset, pause and invalid inputs. It compares the native winning PNG with the browser canvas using a mean absolute channel error below 0.1 on a 0–255 scale. This checks specific recordings, without guaranteeing identical floating point results for arbitrary games.

Run `node tools/web-player-parity.mjs --gpu` on a WebGPU machine to require hardware rendering. This compares browser screenshots to the same reference PNGs with a mean absolute channel error below 5, checks the follow camera in Lantern Run and forces device loss after winning Moon Orchard. The recovered frame must satisfy the CPU tolerance.

Add `--timing` to either command to measure Moon Orchard with idle input in headless Chrome. After eight warmup callbacks, the test counts animation frame callbacks and simulation ticks over at least 2.5 seconds. This includes browser scheduling and is limited by display cadence. It does not measure GPU execution time or guarantee every submitted frame reached a physical display. The player caps elapsed time at 100 ms per frame, so slow software rendering can also slow game time.

One local run on Apple M5 Max with Chrome 159.0.8154.59 at 960 × 640 produced the following measurements.

| Renderer | Elapsed | Callbacks | Callbacks/s | Simulation ticks |
|---|---:|---:|---:|---:|
| WebGPU | 2.517 s | 151 | 60.0 | 301 |
| CPU | 2.633 s | 18 | 6.8 | 216 |

All nine games matched native winning ticks, scores and events in both modes. The winning images had mean absolute channel errors from 0.30 to 1.54 on WebGPU and zero on CPU. The forced GPU loss check preserved the Moon Orchard report and recovered the native preview.
