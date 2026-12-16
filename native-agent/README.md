# Native Agentic3D

The standalone Rust executable supports versioned static assembly authoring and export through the CLI and MCP stdio. Run these commands from the repository root with a Rust toolchain. No npm installation is needed.

```sh
cargo test --locked --manifest-path native-agent/Cargo.toml
cargo build --release --locked --manifest-path native-agent/Cargo.toml
native-agent/target/release/agentic3d compile_glb < examples/assembly.json
```

Use the absolute executable path with no arguments for an MCP server. On Windows use the .exe suffix. Set `AGENTIC3D_HOME` to a writable directory. The default is `.local` under the working directory. Both interfaces create a unique directory under `exports` for each successful export and return a JSON receipt with the asset path, byte count, instances and distinct geometries. The server accepts one JSON-RPC message per line. Pass `{"source":"<scene JSON>","shot":false}` to `compile_glb`. The CLI reads the scene directly and always omits the shot.

Use version 1 assemblies with empty parameters, named box, cylinder, cone and sphere parts, parent transforms and simple matte, metal or glass materials. The [lamp](../examples/assembly.json) exercises three primitive types. Coordinates are in millimetres. The output uses glTF metres and Y up. Camera and lights are validated and excluded from the GLB. Limit source to 32 MB.

## Shared project history

The CLI and MCP server expose the same seven tools. Run `agentic3d help` for schemas. Supply a JSON object after the tool name or use `-` to read the arguments from stdin. The inline `compile_glb` shortcut above works independently of SQLite.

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

Use `replace` with `base`, `label` and a complete `scene` to start a different assembly. An edit merges named parts, lights and materials, updates camera fields or replaces the name and exposure. A null part removes it. Every write validates the resulting assembly and requires the current revision as its base. If another agent commits first, inspect again and reconcile the changes. Restore appends a revision and retains the original.

Omit `select` for the scene or use up to 32 JSON pointers. Large selected values above 512 bytes return a byte count and SHA-256 digest of the host’s compact JSON representation. Key order and numeric formatting can affect digests.

History and inspection work for other scene types too. Inspection reports `unsupported` when geometry counts are unavailable. Use the [full host](../docs/AGENT-BUILD.md) for procedural scenes, simulation, animation and rendering. There is no implicit Node fallback. The [interoperability test](../tools/native-parity.mjs) exercises both hosts on the same temporary database.
