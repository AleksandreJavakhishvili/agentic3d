# Deliver an approved preview at twice the size

Eight fresh agents got the [same brief](brief.txt). They had to find the teal lamp among four reviewed finishes, inspect its PNG, deliver the selected design as an editable revision at double width and height with 32 samples, then inspect the final PNG. The brief gave no command examples.

| Selected preview | Final delivery |
|---|---|
| ![Teal lamp at 192×144](preview.png) | ![Teal lamp at 384×288](final.png) |

All four agents with the new build found the scale option. The previous build needed explicit dimensions and nondefault render settings. The new request can use the reviewed render ID directly.

```json
{"base":2,"label":"Approved","scene":{"renderId":"<selected ID>"},"deliver":{"scale":2,"samples":32}}
```

## Results

[Session records and delivery checksums](results.json) include four sessions per build across two rounds at medium effort. All eight passed. Every exported PNG, GLB and scene matched an independent explicit delivery byte for byte.

| Median per task | 66aead7 | With scale |
|---|---:|---:|
| Total tokens including cached input | 114,946 | 98,730 |
| Uncached input | 6,128 | 5,066.5 |
| Output | 747 | 633.5 |
| Studio invocations | 6.5 | 6 |
| Elapsed seconds | 32.674 | 29.357 |

Median total tokens fell 14.1%, output tokens fell 15.2% and elapsed time fell 10.2%. Cached context dominates total tokens. This small trial covers one delivery task. Session length, host load and tool scheduling affect measurements. The fourth agent in round one started late due to a concurrency limit. No Blender sessions were run here.

## Reproduce

Build matching release executables with web-export and Metal on macOS. Run the setup twice using the previous executable for the baseline.

```sh
AGENTIC3D_BASELINE=/absolute/path/to/66aead7 node benchmarks/scale/setup.mjs
```

Each setup prints four directories in prior, scale, scale, prior order. Give one directory per fresh agent in place of HOME. Launch in directory order for round one and 2, 1, 4, 3 for round two. Use indexed CLI discovery through the generated wrapper. Keep the original directory order for the checker, supplying alternating paths to directories and their own session logs.

```sh
node benchmarks/scale/check.mjs "$home1" "$log1" "$home2" "$log2" "$home3" "$log3" "$home4" "$log4"
```

The checker accepts additional groups of four pairs. It matches both viewed images in the tool responses, checks the final saved revision, compares delivery settings and hashes files against an explicit build from the original fixture with only the approved color changed. It checks the ten-call and three-minute limits. The measured release used the same indexed help as the published implementation. The full replace description was subsequently clarified for callers supplying an entire scene.
