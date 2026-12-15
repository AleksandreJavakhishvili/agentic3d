# Agentic3D v0.2.0-alpha.1

[Project page](https://aleksandrejavakhishvili.github.io/agentic3d/) · [Source and setup](https://github.com/AleksandreJavakhishvili/agentic3d/tree/v0.2.0-alpha.1#readme)

This first public preview includes a local studio for external agents and two standalone browser demos. Download either HTML file, open it in a desktop browser with WebGL 2 and WebAssembly, and use the keyboard. No account or server is needed for playback.

- **Drone Park** — Press P to replay a recorded flight through the gates. Use the controls panel to fly the quadcopter yourself.
- **Return Trip** — Tap Space when the stripe enters mint. Choose Watch replay to see a winning run driven by the Agentic3D motor solver.
- **SHA256SUMS.txt** — Verify the two files with `shasum -a 256 -c SHA256SUMS.txt` in the download directory.

The source includes the CLI, MCP server, SDK, revision history, scene authoring, CPU and Metal rendering, simulation and game packaging. Node 24, npm and stable Rust with the wasm32-unknown-unknown target are required for the core build. See the README for renderer, CAD, video and desktop requirements.

## Preview limits

Rapier remains the default rigid backend. The experimental Agentic3D solver runs shared Rust kernels through Node-API and WebAssembly. The host still dispatches simulation intervals and handles some contact shapes, cloth and controllers. Only selected physics properties have formal checks. The demo browser checks ran in Chrome on Apple silicon. This release provides source and browser demos. Desktop builds require local compilation. Linux and Windows desktop replay coverage is pending.
