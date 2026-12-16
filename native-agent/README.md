# Native Agentic3D

The standalone Rust executable supports versioned static assembly authoring and export through the CLI and MCP stdio. Run these commands from the repository root with a Rust toolchain. No npm installation is needed.

```sh
cargo test --locked --manifest-path native-agent/Cargo.toml
cargo build --release --locked --manifest-path native-agent/Cargo.toml
native-agent/target/release/agentic3d compile_glb < examples/assembly.json
```

Use the absolute executable path with no arguments for an MCP server. On Windows use the .exe suffix. Set `AGENTIC3D_HOME` to a writable directory. The default is `.local` under the working directory. Both interfaces create a unique directory under `exports` for each successful export and return a JSON receipt with the asset path, byte count, instances and distinct geometries. The server accepts one JSON-RPC message per line. Pass `{"source":"<scene JSON>","shot":false}` to `compile_glb`. The CLI reads the scene directly and always omits the shot.

Use version 1 assemblies with empty parameters, named box, cylinder, cone, sphere and mesh parts, parent transforms and simple matte, metal or glass materials. The [lamp](../examples/assembly.json) exercises three primitive types. Coordinates are in millimetres. The output uses glTF metres and Y up. Camera and lights are validated and excluded from the GLB. Limit source to 32 MB.

## Shared project history

The CLI and MCP server expose the same nine tools. Run `agentic3d help` for schemas. Supply a JSON object after the tool name or use `-` to read the arguments from stdin. The inline `compile_glb` shortcut above works independently of SQLite.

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
