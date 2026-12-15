# Portable optical analysis

The first Rust core feature is Diamond Lab face-up optical tracing. A dependency-free kernel builds a triangle hierarchy and traces double-precision rays. Both WebAssembly and the native executable use the same implementation. The TypeScript reference remains available for portability and comparison. The [rigid physics crate](PHYSICS-COVERAGE.md) builds separately for the desktop host and offline games.

## Build and use

Install Node 24, npm dependencies (`npm ci`), Rust 1.87 or newer and the WebAssembly target. From the repository root, run

```sh
rustup target add wasm32-unknown-unknown
npm run core:build
npm run -s x diamond_search '{"optics":"wasm","limit":4}'
npm run -s x diamond_lab '{"optics":"native","backend":"auto","cuts":[{"cut":"pear"}]}'
npm run diamond:live
```

Open `../Diamond Live.html` directly in a browser. It embeds a worker, WebAssembly and the procedural cuts. It needs no server or network. The worker renders a small preview while controls change, then a 384 × 384 map. Save PNG exports the displayed map. The [ray model and limitations](DIAMOND-LAB.md) apply.

The CLI, MCP and SDK accept `optics` on both study commands. The SDK also supports `analyzeCut(geometry, { size: 128, ior: 2.417, optics: 'wasm' })`. Reports identify the selected optical engine separately from the render backend.

| optics     | Execution                                                 |
| ---------- | --------------------------------------------------------- |
| auto       | Uses local release WASM when built, otherwise TypeScript  |
| wasm       | Loads and reuses one WASM instance in the current process |
| native     | Starts a Rust binary for each batch of up to 64 designs   |
| typescript | Original algorithm using Three.js                         |

Explicit requests fail if the requested build is missing. Rebuild after Rust changes and restart long-running MCP processes to refresh the cached module. Build output stays under `portable/target`. The native reader accepts a sequence of little-endian records with a u32 coordinate count, u32 map size, f64 index of refraction and f64 XYZ triples in triangle order. Both adapters return one byte per ray in row-major order. Values 0 through 3 represent background, upper exit, leakage and unresolved rays respectively.

## Reproduce and verify

```sh
npm run core:test
npm run core:bench -- --grid
TEST_CORE=1 npm run verify
```

The first command builds both targets and Diamond Live, runs Rust tests, checks every sampled pixel against the reference, compares shortlists and drives the offline worker in Chrome. The benchmark measures warm median latency for nine batches of six prebuilt meshes including transfer and native process startup. The optional grid measures a single full search per backend including mesh generation, ray tracing and ranking, then checks the top 24 entries. Timings depend on hardware and scene complexity.

### Local measurement

Apple M5 Max, macOS arm64, Node 24, Rust 1.91.1 release build. Each grid used 32 × 32 rays per design. All six cut maps matched pixel for pixel at both benchmark resolutions. All engines returned the same top 24 designs and scores.

| Workload            | TypeScript | WebAssembly | Native Rust |
| ------------------- | ---------: | ----------: | ----------: |
| Six 32 × 32 maps    |   34.84 ms |    13.24 ms |    12.67 ms |
| Six 128 × 128 maps  |  399.05 ms |   148.19 ms |   117.39 ms |
| 2,160-design search |    11.38 s |      4.33 s |      3.57 s |

These measurements cover optical analysis only. A full lighting study also spends time rendering images and writing files.

## Platform checks

The [flight trainer](DRONES.md) uses a native Rust binary for threaded sweeps and the same CPU kernel in browser WebAssembly for interactive use. For a Windows build install the Rust MSVC toolchain and Visual Studio C++ build tools. On Linux install a system linker and C++ compiler. Node 24 and Rust 1.91.1 were used for local checks. The [desktop viewer](DESKTOP.md) is packaged on each target OS.

| Target | Local evidence |
| --- | --- |
| macOS ARM64 | Native and browser tests, desktop packaging and launch |
| Linux ARM64 in Docker | Rust tests, native replay byte comparison against macOS, Node WASM replay, offline package generation, C++ CPU rendering |
| Windows x64 | Rust MSVC target checked with cargo check. Native execution and desktop launch pending |
| NVIDIA | No device tested. Browser WebGL 2 handles rendering and particle simulation when available. Software fallback may be selected |

The native Metal ray tracer requires compatible Apple hardware. Other platforms use the C++ CPU ray tracer. Set CXX to a compiler executable path to override discovery. There is no CUDA or OptiX backend. The [CI workflow](../.github/workflows/simulation.yml) exercises the core and browser packages on all three operating systems. Browser tests permit software rendering and cannot certify any particular GPU.
