# Does the embedded Python client save tokens?

**No saving in this trial.** Two agents used the Python client and two used the CLI directly from Python. All four finished and revised an original tabletop radio. The client group used 22.1% more total tokens including cached input and 4.9% more uncached input. Output fell by 6.7%. The client group took 1.4% more active time in aggregate. Two trials per method cannot establish a general effect or a billing difference.

| Pair | Direct CLI | Python client |
|---|---|---|
| 1 original | ![Direct 1](direct-1/first.png) | ![Client 1](client-1/first.png) |
| 1 revision | ![Direct 1 revised](direct-1/revised.png) | ![Client 1 revised](client-1/revised.png) |
| 2 original | ![Direct 2](direct-2/first.png) | ![Client 2](client-2/first.png) |
| 2 revision | ![Direct 2 revised](direct-2/revised.png) | ![Client 2 revised](client-2/revised.png) |

Two blind AI reviewers saw the pairs in opposite orders. Both preferred direct 1 and client 2 at both stages. They cited finish, chrome and grille detail. They also noted metallic or green edges on some ivory handles. Three artists approximated enamel with a metallic material. Direct 1 chose matte and added a dark seat behind each new button.

## Effort and validation

| Artist | Seconds | Total tokens | Uncached input | Output | Calls | Original meshes retained |
|---|---:|---:|---:|---:|---:|---:|
| Direct 1 | 98.320 | 177,253 | 8,990 | 3,685 | 10 | 223/223 |
| Client 1 | 88.159 | 181,378 | 8,908 | 3,098 | 10 | 220/220 |
| Client 2 | 101.098 | 211,033 | 8,884 | 3,458 | 12 | 225/225 |
| Direct 2 | 88.236 | 144,233 | 7,976 | 3,345 | 8 | 224/224 |

[Recorded usage](results.json) includes discovery, client extraction and inspection where applicable, errors, refinement and revision. Both paths ran on 1fc63ba with standard input and compact receipts. This compares workflows including setup. It cannot isolate helper code from differences in artistic choices. All four used the same model at medium effort in parallel. No human repaired a submission.

The [audit](audit.mjs) checks source and PNG hashes, GLB validation results, geometry retention, deadline, visual inspection, a single existing grip material reassignment and two matching horizontal buttons. It allows the two added button seats. Color and appearance require review. All eight PNGs and GLBs replayed exactly using CPU paired studio rendering at 512×512 and 32 samples. All four projects restored the original scene. The requested CPU was the default, although all four agents retried after using an unsupported device key. Both client artists encountered malformed open lathe outlines. Subsequent builds accept deliver.device as an alias for backend and suggest closed profiles for hollow rings.

## Repeat

Build the release native CLI with web-export and metal on macOS. For historical hashes set AGENTIC3D_REPLAY to the original executable. From studio with dependencies installed run

```sh
node benchmarks/radio/audit.mjs
node benchmarks/radio/replay.mjs
sh benchmarks/radio/setup.sh
```

For fresh sessions replace HOME in the [brief](brief.txt) with the isolated directory. Append [common instructions](common.txt) and either [direct](direct.txt) or [client](client.txt) in setup order. Send the [revision](revision.txt) only after the initial response. Use the four method, directory and private log triples as arguments to `node benchmarks/songbird/check.mjs`. Preserve the original scene and PNG files. Keep session logs private. For the archived Python scripts run `./studio init python > author.py` first for client runs, then `python3 build.py 1` and `python3 revise.py 2` from a fresh workspace. The hash replay uses the editable JSON directly.
