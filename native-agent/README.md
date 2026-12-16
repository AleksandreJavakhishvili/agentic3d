# Native Agentic3D

The standalone Rust executable supports static assembly export through the CLI and MCP stdio. Run these commands from the repository root with a Rust toolchain. No npm installation is needed.

```sh
cargo test --locked --manifest-path native-agent/Cargo.toml
cargo build --release --locked --manifest-path native-agent/Cargo.toml
native-agent/target/release/agentic3d compile_glb < examples/assembly.json
```

Use the absolute executable path with no arguments for an MCP server. On Windows use the .exe suffix. Set `AGENTIC3D_HOME` to a writable directory. The default is `.local` under the working directory. Both interfaces create a unique directory under `exports` for each successful call and return a JSON receipt with the asset path, byte count, instances and distinct geometries. The server accepts one JSON-RPC message per line. Pass `{"source":"<scene JSON>","shot":false}` to `compile_glb`. The CLI reads the scene directly and always omits the shot.

Use version 1 assemblies with empty parameters, named box, cylinder, cone and sphere parts, parent transforms and simple matte, metal or glass materials. The [lamp](../examples/assembly.json) exercises three primitive types. Coordinates are in millimetres. The output uses glTF metres and Y up. Camera and lights are validated and excluded from the GLB. Limit source to 32 MB.

Only this tool is registered. There is no implicit Node fallback. For procedural shapes, history, simulation, animation, rendering or other commands, use the [full host](../docs/AGENT-BUILD.md). Native support is gated on scene and export parity tests.
