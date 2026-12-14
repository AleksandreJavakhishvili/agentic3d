# Repeated box assemblies to GLB

Sculta started faster at all four sizes. With persistent processes, Sculta had the lower median at 8 boxes and Exploratium at 64, 256 and 512. Exploratium wrote smaller GLBs at every size. Both runs gave the same ordering.

Both runs used the production MCP entry points. Exploratium received `compile_glb` with `shot: false` and wrote to a fresh workspace export directory. Sculta received `eval` and wrote to the specified path. This measures a particular file export workflow. It cannot establish general modeling performance, rendering quality or performance on other hardware.

## Measurements

Each timing cell gives the median in milliseconds for run 1 / run 2. Each run used six fresh process samples and twenty persistent process samples per engine and size. Sizes are exact GLB bytes, identical across runs and modes.

| Boxes |  Cold Exploratium | Cold Sculta MCP | Warm Exploratium | Warm Sculta MCP | Exploratium bytes | Sculta bytes |
| ----: | ----------------: | --------------: | ---------------: | --------------: | ----------------: | -----------: |
|     8 | 177.833 / 180.697 |   2.914 / 3.007 |    0.409 / 0.377 |   0.239 / 0.241 |             2,260 |        3,452 |
|    64 | 177.195 / 179.409 |   3.856 / 4.087 |    0.616 / 0.749 |   0.723 / 0.774 |             6,364 |       17,768 |
|   256 | 175.263 / 177.717 |   6.001 / 5.817 |    1.163 / 1.259 |   2.489 / 2.488 |            20,964 |       67,600 |
|   512 | 176.634 / 178.512 |   9.059 / 9.293 |    1.615 / 1.628 |   5.331 / 5.369 |            40,528 |      133,960 |

Sculta includes per-part diagnostics and export information. At 512 boxes the response was 101,942 bytes versus 244 bytes for Exploratium. Generating and transporting those diagnostics costs time. The input languages, metadata, material defaults and mesh reuse strategies also differ. GLB sizes include each writer's metadata. The small warm differences at 8 boxes are particularly sensitive to scheduling.

## Measurement boundaries

- Both receive one prebuilt newline-delimited JSON-RPC tool request on stdin, parse native scene text, evaluate all named parts, write a new GLB on the same temporary filesystem and reply on stdout. Sculta receives `scene: true` and `strict: false`. The benchmark invokes the tool directly without MCP discovery or negotiation. Engine order alternates within each pair of trials.
- Cold measures wall time from process launch through exit, including Node and tsx loading for Exploratium. OS and compiler caches may be warm. Build time is excluded.
- Warm measures wall time from request submission through receipt of the complete response line. Each size starts fresh workers and discards five warmup requests per engine. Sculta receives a separate untimed `tx reset` before each evaluation. Exploratium constructs a fresh scene per request. No previous output file exists at submission.
- Fixture construction, file removal, response validation and GLB verification run outside the timer. Neither path requests a disk durability barrier. The report retains every measured time without outlier filtering.

## Geometry checks

One deterministic 8 × 8 × 8 lattice supplies prefixes of 8, 64, 256 and 512 named boxes. Spacing is 15, 13 and 11 mm. Twelve repeating dimension combinations vary across all axes. Both inputs use the same millimetre centers and full extents. There are no unions, lights, cameras in the output, or render jobs.

The harness decodes every GLB including warmups through glTF Transform. It traverses the scene, applies world matrices, converts glTF metres back to Z-up millimetres and matches every mesh node to its unique expected name. Each coordinate must lie within 0.00001 of a corner in half-extent units. Each box must have six outward faces with two complementary triangles per face, allowing either diagonal. Missing parts, duplicates, extra geometry, wrong scale, wrong winding and stale or missing files fail the run. The check covers geometry, leaving shading and metadata outside its scope. All 248 exports per run passed.

## Reproduce

Run from `studio/` with the project's dependencies installed. The benchmark checks the pinned HEAD and tracked checkout changes. Build the release executable in a fresh temporary checkout. Sculta stays external to the project.

```sh
set -eu
work=$(mktemp -d)
pin=ad920b892b0e4db71b7876c4367418a1d02ffeca
git init -q "$work/repo"
git -C "$work/repo" fetch --depth 1 https://github.com/wrong-nebula/sculta.git "$pin"
git -C "$work/repo" checkout --detach FETCH_HEAD
(cd "$work/repo" && cargo build --release --locked --bin sculta-mcp)
for run in 1 2; do
  node --import tsx tools/compare.ts "$work/repo" > "$work/run-$run.json"
done
echo "$work"
```

Recorded on Apple M5 Max, macOS 26.5, Node 24.22.1, tsx 4.23.16, Rust and Cargo 1.91.1. Sculta was pinned from main at [ad920b8](https://github.com/wrong-nebula/sculta/tree/ad920b892b0e4db71b7876c4367418a1d02ffeca). The two raw reports are [run 1](results/mcp-1.json) and [run 2](results/mcp-2.json).
