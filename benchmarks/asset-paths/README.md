# Import and revise a rover

Eight fresh agents imported an existing rover with 93 qualified procedural references, changed one finish, then received an unannounced second finish request. Each stage required an editable save, GLB, 256 px PNG and image inspection. [Brief](brief.txt) · [Revision](revision.txt) · [Round one](trial1.json) · [Round two](trial2.json)

| Both turns combined | ab651c3 | ed0ea22 |
|---|---:|---:|
| Verified sessions within limits | 4/4 | 4/4 |
| Failed import calls | 4 | 0 |
| Failed edit calls | 2 | 2 |
| Median total tokens including cache | 112,916.5 | 93,161.5 |
| Median uncached input | 5,384.5 | 4,747.5 |
| Median output | 822.5 | 702 |
| Median agent tool calls | 7 | 5.5 |
| Median active seconds | 35.37 | 30.97 |
| All tokens per successful delivery | 114,733 | 93,830.5 |

Accepting qualified references cut median tokens by 17.5% and median active time by 12.4% in this targeted test. Every earlier agent encountered the import error. Two agents on each build used an unsupported dotted edit key. All recovered without intervention. All eight sessions produced byte-identical artifacts at each stage, so a blind visual preference test would show identical images. The draft deliberately exercises the earlier failure. This small sample does not measure how often it occurs in ordinary work, creative modeling, billing or performance against Blender.

## Reproduction

Build each release CLI with web-export and metal features, LTO off and 16 codegen units. Point AGENTIC3D_BASELINE at the absolute earlier executable and use the later checkout for verification. Run `node benchmarks/asset-paths/setup.mjs` twice. Each round assigns directories in prior, current, current, prior order. Use isolated gpt-6.3-astra agents at medium effort. Replace DIR with the assigned directory. The first round launched in two staggered pairs due to worker availability. The second launched together. Record the number of lines in each calls file before sending the revision to the same agent. Time sums both active turns, excluding the gap between briefs.

Run `node benchmarks/asset-paths/check.mjs LOCAL.json` per round with an array of objects containing home (directory), log (private session JSONL path), split (first turn engine calls) and build (prior or current). Keep this mapping and session logs private. The audit reopens each database copy, compares against a fresh direct-key export, checks image inspection and GLB validity, and restores revision three. Run `node benchmarks/asset-paths/summary.mjs` to check the published counters and artifact hashes.

## Follow-up on the edit failures

All four failed edits used `materials.Mint.color` as a flat key. After the study, the native patch parser gained support for this syntax. Run `node benchmarks/asset-paths/replay.mjs` with the newer CLI to apply both the qualified import and dotted edit without repair. It compares both bundles against the reviewed hashes, checks the single changed color in the receipt and restores the first revision. No new session costs were inferred from this replay.
