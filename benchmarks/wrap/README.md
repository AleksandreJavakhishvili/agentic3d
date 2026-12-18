# Curved strip authoring

The [rover trial](../rover/README.md) used dozens of overlapping boxes for two roof stripes. These follow-up edits keep the original body, lighting, camera and finish changes. Each stripe now uses a single closed extrusion. The original trial and blind review are unchanged.

| Design | Segmented | Continuous |
|---|---|---|
| 60° shoulder | ![Box stripes](../rover/agentic3d-1/revised.png) | ![Curved strips](1.png) |
| 90° shoulder | ![Box stripes](../rover/agentic3d-2/revised.png) | ![Curved strips](2.png) |

| Edit | New parts | Request tokens | GLB bytes |
|---|---:|---:|---:|
| [First rover](1.json) | 62 → 2 | 4,290 → 149 | 726,836 → 718,216 |
| [Second rover](2.json) | 66 → 2 | 4,576 → 159 | 764,252 → 754,672 |

[Measurements](results.json) count compact JSON for the entire edit request using o200k_base. Each baseline uses the original added parts as a patch and reproduces the original PNG byte for byte. An agent can generate those boxes in a loop. These numbers measure tool payloads only and do not predict session cost. The changed geometry follows the rounded box mesh, so exact pixel parity between methods is not expected.

Run from the repository root with npm dependencies installed and a release CLI. The Python command regenerates images and edit fixtures. The Node check independently applies the saved edits, validates both GLBs, checks each strip for paired edges after welding equal positions, checks original part fields, compares PNG bytes and verifies undo.

The PNG hashes use the historical studio filter. Build f0e86a7 in a separate checkout and use its release executable for these replays. The [backdrop study](../backdrop/README.md) shows the later rendering changes.

```sh
export AGENTIC3D_REPLAY=/absolute/path/to/f0e86a7/agentic3d
uv run benchmarks/wrap/compare.py
node benchmarks/wrap/check.mjs
```

See [authoring constraints](../../native-agent/README.md#wrap-a-rounded-box). Each band overlaps its parent. A closed stripe and closed parent do not certify a fused solid for manufacturing.
