# Metal renderer host

Build and run from `studio/` on an Apple silicon Mac with Metal ray tracing support.

```sh
swiftc -O native/host.swift -o /tmp/studio-metal
/tmp/studio-metal shader.metal scene.bin sums.f32
```

The host compiles the UTF-8 shader source at runtime and looks up the compute kernel `trace`. Pass a self-contained source file with any required Metal standard library includes.

## Scene file

Write little-endian values consecutively without padding. The first 24 bytes are six `uint32` values in order — triangle count T, material count M, light count L, width, height, samples. Only L may be zero. Bit 31 of the samples word enables adaptive sampling. The lower 31 bits hold the positive sample budget. Each following `float4` contains four IEEE 754 float32 values.

| Section in file order | Number of float4 values | Contents |
| --- | ---: | --- |
| Camera | 4 | Settings passed through to the kernel |
| Vertices | 3 × T | World-space xyz and a zero-based material ID in w, encoded as a numeric float |
| Normals | 3 × T | One per vertex in the same order |
| Materials | 2 × M | Two consecutive vectors per material |
| Lights | 4 × L | Four consecutive vectors per light |

The host checks the exact file length, counts, image size, finite vertex positions and integral material IDs in range. The shader and scene writer define the remaining fields.

## Kernel bindings

| Buffer | Metal type | Contents |
| ---: | --- | --- |
| 0 | `raytracing::primitive_acceleration_structure` | Non-indexed triangles in file order, float3 positions with 16-byte stride |
| 1 | `device const float4 *` | Vertices including material IDs |
| 2 | `device const float4 *` | Normals |
| 3 | `device const float4 *` | Materials |
| 4 | `device const float4 *` | Lights, with a zeroed dummy record when L is zero |
| 5 | `constant float4 *` | Four camera vectors |
| 6 | `constant uint4 &` | Width, height, flagged sample budget, L |
| 7 | `device float4 *` | Accumulated pixel sums |
| 8 | `constant uint2 &` | First sample index and batch size |
| 9 | `device float4 *` | Zeroed per-pixel RGB variance accumulator and convergence state, or a dummy vector when adaptive mode is off |

Each dispatch covers exactly width × height threads. Use `uint2 position [[thread_position_in_grid]]` and add the batch sum to `output[position.y * width + position.x]`. The host clears the image once and waits for each dispatch to complete. Sample indices start at zero. For 17 samples the batches are (0, 8), (8, 8) and (16, 1).

## Results

The output contains width × height little-endian float4 records without a header. RGB holds linear sums scaled to the requested budget, so divide by that budget even for pixels that stopped early. The fourth channel holds the actual sample count. A completed pixel retains its sum and count across later dispatches.

Success prints one JSON object to stdout with `device`, `compileMs`, `buildMs`, `renderMs` and `totalMs`. These are wall-clock durations. Compilation includes pipeline creation, build covers the acceleration structure, and render includes output allocation, clearing and all dispatches. Total time includes scene loading and output writing. Errors go to stderr with a nonzero exit status.
