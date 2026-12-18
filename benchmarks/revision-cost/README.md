# How much data does a revision need?

Five existing deliveries changed a shared finish on one part and added geometry. The direct native `edit` requests were **98.1% smaller** than replacing the full scene. Both paths produced the same saved scenes and matched every archived image and GLB hash. These are compact JSON bytes. A Python loop can generate a large request with little agent output, so this does not establish token or time savings.

| Across five revisions | replace | edit |
|---|---:|---:|
| Request bytes | 200,552 | 3,829 |
| Receipt bytes | 1,545 | 1,545 |
| Combined | 202,097 | 5,374 |

[Results by fixture](results.json) cover the second [camera](../camera/README.md) and four [radios](../radio/README.md). The first camera involved a remodel and falls outside this edit pattern. The script identifies the changed part, sends its new material name and adds the new parts, materials and shapes. Both paths use the same 512×512 delivery settings, the same explicit base and `select:[]`. Receipt sizes include paths and IDs, which vary by run.

Run `node benchmarks/revision-cost/replay.mjs` from studio with a release CLI and npm dependencies installed. This rewrites results.json. Setup, scene inspection, validation and undo run outside the byte counts. Each trial uses its own temporary project and restores the original after verifying the revision.
