# Agentic3D for macOS, Windows and Linux

## Package a standalone game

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
