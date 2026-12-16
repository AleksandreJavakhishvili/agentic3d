# One-call motion revision

A new agent repeated the [65% squat task](../transfer/README.md) after the SDK gained integrated interpolation. The [brief](brief.txt) differs only in the output directory. Both sessions used the same model, original scene, mass model, sample rates, 2 mm minimum support margin and 0.5 mm maximum joint gap. The SDK entry point now includes a short example of combining the operations. The agent found the new path and used it in the [generator](generate.mjs).

| Metric | [Earlier agent](../transfer/usage.json) | [Repeat](usage.json) |
|---|---:|---:|
| Seconds | 94.397 | 59.783 |
| Tool calls | 10 | 7 |
| Cached input | 223,208 | 131,585 |
| Uncached input | 19,732 | 13,057 |
| Output | 2,694 | 1,987 |
| Total tokens | 245,634 | 146,629 |
| Peak sampled joint gap, mm | 0.00685 | 0.00705 |
| Minimum support margin at 240 Hz, mm | 6.870 | 6.787 |

The repeat took 36.7% less elapsed agent time and used 40.3% fewer total tokens. Counts include checks and retries inside each artist session. Both passed without a follow-up correction. Most of the token difference was cached input. Billing is unknown. The two sessions were separate runs on the same machine and the agents chose their own verification strategies. One pair cannot isolate the effect of the new operation from the SDK guidance or normal run variation. This comparison covers Agentic3D workflows only.

The [delivered GLB](result.glb) is byte-identical to the [two-stage engine follow-up](../transfer/engine.glb). That follow-up was outside the earlier artist session. The [checker](check.mjs) verifies the digest, editable project round trip, original head track and shared geometry checks at 1,441 playback times. The [engine.glb observations](../transfer/scores.json) apply to these exact bytes. The four margins were 24.678, 23.968, 20.080 and 6.787 mm. They depend on the supplied load model and observation rates.

Run from the repository root after building the Rust backend.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
node --import tsx benchmarks/sway/repeat/generate.mjs
node --import tsx benchmarks/sway/repeat/check.mjs
```
