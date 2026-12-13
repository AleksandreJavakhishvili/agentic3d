# Exploratium for macOS

Open the local Apple Silicon build from the studio directory with

```sh
open release/Exploratium-darwin-arm64/Exploratium.app
```

Choose **Live 3D** to orbit the scene. When renders exist, the viewer opens on a saved still. Live 3D uses the same Three.js WebGL 2 viewport as the browser. Electron uses normal Chromium hardware acceleration and respects driver compatibility checks.

## Project selection

By default the app remembers the absolute path to this checkout's `.local` directory at build time. It reads `studio.sqlite` and the matching images under `renders/` in place. Edits from the existing tools appear through the viewer's regular polling. No project data is copied into the app.

Set `EXPLORATIUM_HOME` at build time to remember a different directory. To override it for one launch, run the executable directly with the path to an existing project directory.

```sh
EXPLORATIUM_HOME="$HOME/my-project" release/Exploratium-darwin-arm64/Exploratium.app/Contents/MacOS/Exploratium
```

If the checkout moves, rebuild or use the override. The desktop app opens SQLite read-only. To initialize a new project, use the existing CLI or `npm run dev` first. Development still uses port 4173 by default and honors `PORT`.

## Build and verify

Run these commands from studio on macOS with the project's local dependencies and Electron runtime already installed.

```sh
node tools/desktop.mjs
node tools/desktop-test.mjs
```

The builder uses the current `dist/`. Run `npm run build` first when the browser viewer changes. The builder bundles the shared server with Vite in a temporary directory and packages it alongside the viewer and Electron entry point. It uses the installed Electron runtime offline, replaces the app output directory for the host architecture, and verifies an ad hoc signature. The build is for local use and has no Developer ID signature or notarization. On Intel Macs the output directory ends in `darwin-x64`.

The Playwright smoke test launches the packaged binary, checks the project and a saved image when available, opens Live 3D, reports the WebGL renderer, checks isolation and HTTP restrictions, and verifies shutdown. It expects a graphical session and hardware acceleration.

## Runtime boundaries

The main process starts the shared GET-only HTTP server on a random port bound to `127.0.0.1`. Closing the last window quits the app and stops the server. Other processes on this Mac can read the viewer endpoints while it runs. The renderer uses a temporary session, Chromium sandboxing, context isolation and no Node integration or preload bridge. Requests are limited to the viewer origin and local data and blob URLs. New windows, page navigation and permission requests are denied. The app runs without Blender, an agent, an installer or a background service.
