# Editable polygon extrusions

[Original project](../../examples/openwork.json) · [Native commands](../../native-agent/README.md#extrude-a-polygon-with-holes) · [Geometry checks](../../tools/native-extrusion-parity.mjs)

![Openwork gold pendant with turquoise center and a ring of small stones](openwork.png)

This 960 × 960 render uses 144 progressive CPU samples, guided denoising and filmic tone mapping. The Rust host reads all four polygon profiles directly. The central rosette contains 21 holes. The renderer still uses the existing C++ CPU tracer.

## Geometry and replay

Run `node --import tsx tools/native-extrusion-parity.mjs` from the repository root after the native GPU release build. The test compares all 47 pendant instances and five more concave multi-hole cases against the SDK. It decodes GLBs and checks bounds within 0.0001 mm and area and signed volume within 0.002%. It also checks welded edge incidence, connectivity, Euler characteristic, rays through the openings and crease normals. Triangulations may differ. A 96 × 96 delivery must reproduce its source, GLB and image hashes when reopened in the same Rust build. This does not establish identical rendering across hosts or manufacturability.

The [impact fixture](../../verification/mesh-catch.mjs) uses an extruded deck with a 12 mm square opening and 0.5 mm bevel. In a 20 ms tick a 4 mm projectile starting at Z = 20 mm falls at 2,000 mm/s in zero gravity. It reaches Z = −20 mm through the center. Over the solid cap, contact occurs at 9 ms and a perfectly elastic rebound ends at Z = 24 mm. The native test checks spheres, boxes and cylinders. Browser tests check a sphere in both CPU and WebGPU display modes. Physics runs in WebAssembly in either browser mode.

Run `node --import tsx tools/native-physics-parity.mjs` and the [web player checks](../../tools/web-player-parity.mjs) with and without `--gpu`. Browser checks require Chrome, a desktop debug build and the release web player.

## Agent edit cost

The [script](../cost/shapes.mjs) starts with a saved revision and a known shape. It measures one MCP edit request and its field receipt, then checks the full scene, matching GLB bytes and undo. [Results](../cost/shapes.json) use o200k_base and exclude setup, discovery, reading the source, verification, rendering and model reasoning.

| Change | Replace shape | Patch field |
|---|---:|---:|
| Pendant tracery bevel | 4,402 | 80 |
| Flange bevel | 148 | 79 |
| Orchard tile radius | 92 | 75 |

The 98.2% reduction applies to the detailed pendant edit. Simple shapes have much less data to resend. Reproduce with `uv run --script benchmarks/cost/discovery.py shapes`. The initial rounded-box candidate, Light Relay, uses a game rule with an unsupported probe. Orchard supplies a supported rounded box for the measured comparison.
