# Repeated box assemblies to GLB

## Native assembly export

The [Rust host with plate support](https://github.com/AleksandreJavakhishvili/agentic3d/tree/adf4c7f/native-agent) exported 512 named boxes on an Apple M5 Max. Median peak RSS was 4.05 MiB for Rust, 160.05 MiB for the full Node source host and 9.77 MiB for Sculta. The [memory samples](results/mcp-bdf8553-plate-host-rss.json) cover six cold launches per server. The [timing samples](results/mcp-bdf8553-plate-host.json) cover six cold launches and twenty warm calls after five warmups. The harness alternates server order and verifies each GLB.

Inline compilation skips database access in Rust. The Node source process loads tsx and the full command registry. Sculta includes additional diagnostics. These measurements combine runtime, dependencies and command scope. The workload exercises box export only. Plate triangulation, rendering and game simulation need separate benchmarks.

### Earlier render host

After linking the CPU renderer into the eleven-tool host, the same 512-box inline export measured 4.25 ms cold, 1.28 ms warm and 3.86 MiB peak RSS on the Mac. The benchmark executes no render and opens no SQLite connection in the Rust process. See the [timings](results/mcp-bdf8553-render-host.json) and [memory measurements](results/mcp-bdf8553-render-host-rss.json). For image comparisons, use the [CPU render checks](../tools/native-render-parity.mjs).

### Nine-tool build

A separate paired run on the same Mac compared the full Node source host, pinned Sculta and the standalone Rust CLI serving MCP. In the results, `Agentic3D` means the Rust executable and `Source` means Node with tsx. This build includes nine tools and bundled SQLite. Inline compilation does not open a project. The Node harness launches each executable directly. See the [timing samples](results/mcp-bdf8553-mesh.json) and [peak RSS samples](results/mcp-bdf8553-mesh-rss.json).

For 512 boxes the Rust process used 3.75 MiB median peak RSS versus 160.16 MiB for Node source and 9.81 MiB for Sculta. Each cold figure covers six launches. Warm results use 20 calls after five warmups. This compares different server scopes and diagnostics. It does not isolate language overhead or predict rendering or physics performance. The Rust GLB uses explicit part matrices and is larger than the full host’s output. The [bundled Node build](AGENT-BUILD.md) is a separate measurement.

The initial one-tool binary measured 3.28 MiB in a separate run ([timings](results/mcp-bdf8553-native.json), [memory](results/mcp-bdf8553-native-rss.json)). The seven-tool release measured 3.72 MiB ([timings](results/mcp-bdf8553-project.json), [memory](results/mcp-bdf8553-project-rss.json)). These runs include other build and system differences.

After preparing the pinned checkout and Node dependencies below, run from the project root on macOS.

```sh
cargo build --release --locked --manifest-path native-agent/Cargo.toml
export AGENTIC3D_MCP_ENTRY=native-agent/target/release/agentic3d
node --import tsx tools/compare.ts "$SCULTA" --paired
node --import tsx tools/compare.ts "$SCULTA" --paired-rss
node --import tsx tools/native-parity.mjs
```

Set `SCULTA` to the pinned checkout path. The parity check validates GLBs from both Agentic3D hosts and checks material names, index counts and world bounds for the lamp with a rotated parent.

## Earlier full Node source runs

Sculta [bdf8553](https://github.com/wrong-nebula/sculta/tree/bdf85539a2b458ba50e2acd92ec8a15d3bbc048b) had lower cold medians at every size in both runs. With persistent workers, Sculta had lower medians at 8 boxes and Agentic3D at 256 and 512. The ordering at 64 boxes changed between runs. Agentic3D produced smaller GLBs throughout. At 512 boxes its files were 69.8% smaller.

Both runs used the production MCP entry points. Agentic3D received `compile_glb` with `shot: false` and wrote to a fresh workspace export directory. Sculta received `eval` and wrote to the specified path. This measures a particular file export workflow. It cannot establish general modeling performance, rendering quality or performance on other hardware.

## Measurements

Each timing cell gives the median in milliseconds for run 1 / run 2. Each run used six fresh process samples and twenty persistent process samples per engine and size. Sizes are exact GLB bytes, identical across runs and modes.

| Boxes |    Cold Agentic3D | Cold Sculta MCP | Warm Agentic3D | Warm Sculta MCP | Agentic3D bytes | Sculta bytes |
| ----: | ----------------: | --------------: | -------------: | --------------: | --------------: | -----------: |
|     8 | 397.237 / 398.908 |   4.034 / 4.074 |  0.590 / 0.641 |   0.356 / 0.358 |           2,260 |        3,460 |
|    64 | 399.790 / 399.469 |   5.121 / 5.315 |  1.064 / 1.174 |   1.075 / 1.126 |           6,360 |       17,776 |
|   256 | 400.811 / 424.802 |   7.986 / 8.258 |  1.807 / 1.882 |   3.735 / 3.738 |          20,960 |       67,608 |
|   512 | 410.056 / 421.906 | 13.009 / 13.099 |  2.876 / 2.973 |   7.892 / 7.941 |          40,524 |      133,968 |

Sculta includes per-part diagnostics and export information. At 512 boxes the last JSON-RPC reply in each series measured 101,940 bytes versus 242 bytes for Agentic3D, excluding the line ending. Temporary path lengths can change these counts. Generating and transporting those diagnostics costs time. The input languages, metadata, material defaults and mesh reuse strategies also differ. GLB sizes include each writer's metadata. The small warm differences at 8 and 64 boxes are particularly sensitive to scheduling.

## Cold memory at 512 boxes

In a separate pass, macOS `/usr/bin/time -l` measured maximum resident set size for six fresh processes per engine, alternating order as in the timing runs. Median peak RSS was **160.03 MiB for Agentic3D** and **9.80 MiB for Sculta**. This includes runtime startup and the export. The parent harness and GLB checks run outside the measured process. No instrumented sample contributes to the timing table. [Individual peaks in bytes](results/mcp-bdf8553-rss.json)

## Tool discovery

| Server configuration        | Advertised entries | UTF-8 bytes | o200k_base tokens |
| --------------------------- | -----------------: | ----------: | ----------------: |
| Agentic3D compact selection |                  5 |       7,541 |             1,750 |
| Sculta default              |                  4 |       3,465 |             1,129 |

Agentic3D used `--compact --tools compile_glb,inspect,edit,export` to cover the measured export and related inspection, editing and export operations. Compact mode adds `describe_input` for deferred schema lookup. Sculta advertised `eval`, `inspect`, `tx` and `export`. The selections differ in scope and capability. Agentic3D's default catalog is larger.

The harness counts each complete `tools/list` result object with `JSON.stringify(reply.result)` and tiktoken 0.12.0 via uv. This excludes the JSON-RPC envelope, newline, follow-up lookups and task execution. These counts describe serialized discovery only. They cannot predict model usage, cost or task success. [Listings and counts](results/mcp-bdf8553-discovery.json)

## Measurement boundaries

- Both receive one prebuilt newline-delimited JSON-RPC tool request on stdin, parse native scene text, evaluate all named parts, write a new GLB on the same temporary filesystem and reply on stdout. Sculta receives `scene: true` and `strict: false`. The benchmark invokes the tool directly without MCP discovery or negotiation. Engine order alternates within each pair of trials.
- Cold measures wall time from process launch through exit, including Node and tsx loading for Agentic3D. OS and compiler caches may be warm. Build time is excluded.
- Warm measures wall time from request submission through receipt of the complete response line. Each size starts fresh workers and discards five warmup requests per engine. Sculta receives a separate untimed `tx reset` before each evaluation. Agentic3D constructs a fresh scene per request. No previous output file exists at submission.
- Fixture construction, file removal, response validation and GLB verification run outside the timer. Neither path requests a disk durability barrier. The report retains every measured time without outlier filtering.

## Geometry checks

One deterministic 8 × 8 × 8 lattice supplies prefixes of 8, 64, 256 and 512 named boxes. Spacing is 15, 13 and 11 mm. Twelve repeating dimension combinations vary across all axes. Both inputs use the same millimetre centers and full extents. There are no unions, lights, cameras in the output, or render jobs.

The harness decodes every GLB including warmups through glTF Transform. It traverses the scene, applies world matrices, converts glTF metres back to Z-up millimetres and matches every mesh node to its unique expected name. Each coordinate must lie within 0.00001 of a corner in half-extent units. Each box must have six outward faces with two complementary triangles per face, allowing either diagonal. Missing parts, duplicates, extra geometry, wrong scale, wrong winding and stale or missing files fail the run. The check covers geometry, leaving shading and metadata outside its scope. All 248 exports per timing run and all 12 memory exports passed.

## Reproduce

Run from `studio/` with the project's dependencies installed. The benchmark checks the pinned HEAD and tracked checkout changes. Build the release executable in a fresh temporary checkout. Sculta stays external to the project.

```sh
set -eu
work=$(mktemp -d)
export AGENTIC3D_HOME="$work/home"
pin=bdf85539a2b458ba50e2acd92ec8a15d3bbc048b
git init -q "$work/repo"
git -C "$work/repo" fetch --depth 1 https://github.com/wrong-nebula/sculta.git "$pin"
git -C "$work/repo" checkout --detach FETCH_HEAD
(cd "$work/repo" && cargo build --release --locked --bin sculta-mcp)
for run in 1 2; do
  node --import tsx tools/compare.ts "$work/repo" > "$work/run-$run.json"
done
# macOS only
node --import tsx tools/compare.ts "$work/repo" --rss > "$work/rss.json"
# Requires uv and access to tiktoken and the encoding data
node --import tsx tools/compare.ts "$work/repo" --discovery > "$work/discovery.json"
echo "$work"
```

Recorded 2026-12-16 on Apple M5 Max, macOS 26.5, Node 24.22.1, tsx 4.23.16, Rust and Cargo 1.91.1. Agentic3D ran from the shared working tree at `57a6928` with concurrent development activity, including a Rust build. The machine was not isolated. [Timing run 1](results/mcp-bdf8553-1.json) and [timing run 2](results/mcp-bdf8553-2.json) retain all samples.

## Historical measurements

The earlier [ad920b8](https://github.com/wrong-nebula/sculta/tree/ad920b892b0e4db71b7876c4367418a1d02ffeca) reports remain available as [run 1](results/mcp-1.json) and [run 2](results/mcp-2.json). The table uses the same milliseconds and bytes convention. The 512-box responses measured 244 bytes for Agentic3D and 101,942 for Sculta. Differences between dates cannot be attributed to a revision alone.

| Boxes |    Cold Agentic3D | Cold Sculta MCP | Warm Agentic3D | Warm Sculta MCP | Agentic3D bytes | Sculta bytes |
| ----: | ----------------: | --------------: | -------------: | --------------: | --------------: | -----------: |
|     8 | 177.833 / 180.697 |   2.914 / 3.007 |  0.409 / 0.377 |   0.239 / 0.241 |           2,260 |        3,452 |
|    64 | 177.195 / 179.409 |   3.856 / 4.087 |  0.616 / 0.749 |   0.723 / 0.774 |           6,364 |       17,768 |
|   256 | 175.263 / 177.717 |   6.001 / 5.817 |  1.163 / 1.259 |   2.489 / 2.488 |          20,964 |       67,600 |
|   512 | 176.634 / 178.512 |   9.059 / 9.293 |  1.615 / 1.628 |   5.331 / 5.369 |          40,528 |      133,960 |
