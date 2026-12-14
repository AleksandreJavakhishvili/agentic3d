# Pip cost study

Two different questions need separate measurements. The artist comparison measures complete Codex tasks. The renderer comparison uses the same geometry in both engines and removes agent work from the timing.

Run `node benchmarks/cost/dashboard.mjs` for `../Agent cost.html` with both image pairs, editable token rates and renderer timings. The report works offline.

## Agent usage

Run `node benchmarks/cost/compare.mjs` to read the [aggregate counters](usage.json). Add three rates per million tokens in the order uncached input, cached input, output. For example, `node benchmarks/cost/compare.mjs 1 0.1 5` uses illustrative weights. Use your own contract rates for money estimates.

| Round | Tool | Calls | Uncached input | Cached input | Output | Total | Example cost units |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | Agentic3D | 9 | 12,899 | 154,799 | 4,107 | 171,805 | 0.04891 |
| 4 | Blender | 2 | 4,930 | 34,861 | 3,882 | 43,673 | 0.02783 |
| 5 | Agentic3D | 5 | 5,696 | 78,202 | 4,049 | 87,947 | 0.03376 |
| 5 | Blender | 5 | 16,239 | 63,255 | 4,399 | 83,893 | 0.04456 |

Each row uses the last cumulative token counter from one completed, isolated artist task on the same model. Calls count outer tool invocations, including polls. Output already includes reasoning. Cached input is part of input. Total counts every token, including repeatedly cached context. These figures include tool and system context, instructions and error correction. They exclude orchestrator, reviewer, SDK development and benchmarking work. No dollar invoice was available. Cache state differed across agents. The example weights make Agentic3D 75.8% more expensive in round four and 24.2% less expensive in round five. Equal token weights make it 4.8% more expensive in round five.

For a new isolated task run `node tools/agent-cost.mjs /path/to/single-task.jsonl` with the same optional rates. The tool reads only the named file and prints aggregate counters. Keep raw logs outside the repository. The tool rejects incomplete and multi-turn sessions, mixed models, inconsistent totals and explicit cache-write usage.

The [fourth round](../pip/round4/protocol.md) Agentic3D artist spent seven calls discovering the API. [Round five](../pip/round5/README.md) supplied a short SDK guide and required two validation fixes. Agentic3D used 48.8% fewer total tokens than its previous run. The tasks have different instructions, cache histories and implementations. One pair per round cannot establish a causal effect or population advantage. Review quality before choosing a tool on price.

## Render throughput

The [recorded run](timings.json) used 422,236 triangles on an Apple M5 Max. Median seconds per PNG were as follows.

| Backend | Agentic3D | Blender Cycles |
| --- | ---: | ---: |
| Metal | 0.382 | 2.951 |
| CPU | 33.694 | 11.806 |

Agentic3D completed this Metal job 7.7 times as fast, while Cycles completed the CPU job 2.9 times as fast. One host, one scene and three trials give a limited comparison. Other workloads on the host were not controlled.

On an Apple silicon Mac with Blender 4.5.3 and Metal available, run from the studio root.

```sh
BLENDER=/Applications/Blender.app/Contents/MacOS/Blender sh benchmarks/cost/run.sh > timings.json
```

The harness prints a temporary output directory on stderr with paired PNGs and offline comparison pages. It uses the fourth-round Agentic3D scene with both pedestal boundaries closed and the environment disabled. The binary frame supplies identical triangle coordinates, shading normals, material inputs, orthographic camera and three rectangular panel transforms to the adapter. Blender receives an expanded triangle mesh with custom normals. Both render at 1024 square, fixed 64 samples and denoising. This adapter supports the opaque study fixture only. The studio and its runtime never load Blender.

The timer starts with the scene loaded and ends after writing the PNG. Agentic3D includes frame encoding, native process start, rendering and image development. Blender includes Cycles setup inside the render call. Both exclude authoring, host startup and initial scene construction. Each backend has one unscored warmup followed by three measured runs. Compare medians on the same host. The warmup is not a cold-start measurement. Metal kernels may have been compiled previously. BSDFs, light calibration, bounce limits, sampling, denoising and display curves differ. Equal sample counts do not guarantee equal error or visual quality. Wall time gives a compute cost estimate only when multiplied by an applicable machine rate. Energy and billing were not measured.
