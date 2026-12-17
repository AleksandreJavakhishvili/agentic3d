# Do smaller catalogs save agent tokens?

On one character revision, the scoped CLI catalog used fewer total tokens in all four pairs. All eight agents delivered the same editable change, GLB and PNG. The second pair was slower with scoped help. The agents shared a machine and ran concurrently within each round.

| Round and order | Full tokens | Scoped tokens | Full seconds | Scoped seconds |
|---|---:|---:|---:|---:|
| Original, full first | 125,123 | 88,795 | 27.905 | 23.982 |
| Original, scoped first | 108,764 | 101,478 | 25.237 | 27.806 |
| Finish fields, full first | 108,724 | 101,493 | 26.320 | 26.314 |
| Finish fields, scoped first | 92,380 | 74,854 | 27.618 | 20.790 |
| Sum | 434,991 | 366,620 | 107.080 | 98.892 |

Total tokens fell 15.7%, including cached input. Uncached input totaled 28,300 versus 16,365 and output totaled 2,176 versus 1,923. The counters reported zero separate reasoning tokens. Cache reuse, tool batching and retries vary. These figures include agent instructions, exclude orchestration and verification, and do not establish billed cost. The catalog was chosen in advance and each agent was required to read it. Clients with deferred discovery can behave differently.

In the [original round](baseline.json) on a0420be one full-catalog agent saw a material summary and attempted to create a matte material without roughness. Validation rejected the edit. The agent inspected the original and retried successfully. The first wrapper count includes one additional coordinator inspection of revision 2, so the agent itself made eight invocations. It received no help. The second [round](finish.json) exposed roughness, IOR, dispersion and grain when present. All four succeeded on their first edit. This sample is too small to attribute the difference in retries to that change.

## Compact discovery with all tools available

Eight more fresh agents ran the same hood revision with access to every tool. The compact arm saw shorter CLI help and could request individual argument definitions. Each round launched four independent sessions concurrently in full, compact, compact, full order. Both rounds used the same model and medium effort. All eight passed complete scene comparison, GLB and PNG checks, regeneration and undo. Each row sums two sessions per mode, including retries.

| Round | Full total tokens | Compact total tokens | Full seconds | Compact seconds | Failed commands, full / compact |
|---|---:|---:|---:|---:|---:|
| [Initial](compact-initial.json) | 226,233 | 179,158 | 51.032 | 48.190 | 0 / 1 |
| [Pointer example](compact.json) | 191,165 | 176,741 | 44.797 | 48.309 | 0 / 0 |

One agent in the initial compact arm retried an edit after a rejected JSON Pointer. The second build added a pointer example to compact listings and a more specific validation error. In the second round compact help used 7.5% fewer total tokens including cached input, with 6,443 versus 14,272 uncached input tokens and 1,036 versus 1,007 output tokens. Both compact agents performed three inspections apiece while both full agents performed two. Elapsed time rose 7.8%. With two agents per mode on the final build we cannot establish a reliable speedup or a change in retry rate.

Run `node benchmarks/catalog/setup.mjs compact` and pass `--compact` before the eight paths to the checker below. Use the same brief. The [scripted MCP comparison](../cost/README.md#tool-listing-plus-revision) measures serialized exchanges separately from agent usage.

## Repeat the experiment

Build the release binary with GPU features as in the [cost study](../cost/README.md). From the studio root run `node benchmarks/catalog/setup.mjs` on a POSIX system. It prints four temporary homes in full, scoped, scoped, full order. Assign one fresh session to each with the same model and medium effort. Replace HOME in the following brief with its directory.

> Work only in HOME. Use only shell calls to ./studio in that directory, no other commands, files, agents or repo inspection. This is a fresh client task. First run ./studio help unfiltered with max_output_tokens 9000 and read the tool catalog. Then use ./studio TOOL 'JSON' as needed. In the existing project change ONLY the hood's color to #758bff. Give the hood a new material named iris matching its current finish. Leave every other part and existing material unchanged. Save one editable revision, export that revision as GLB, and render it once at 320x240, 4 samples, default other settings. Keep the new revision current. No image review required. Within 3 minutes and at most 10 studio invocations, report revision and output paths briefly.

The wrapper limits CLI help and calls in the scoped arm to inspect, edit, export_glb, render and restore. It assumes cooperating agents and provides no OS isolation. Keep private logs outside Git. Run the check with each home immediately followed by its corresponding complete single-turn session log.

```sh
node benchmarks/catalog/check.mjs "$a" "$logA" "$b" "$logB" "$c" "$logC" "$d" "$logD"
```

The check compares the entire saved scene, validates glTF, checks hood and gem materials, decodes the PNG, then regenerates both files and tests undo in a copy. Calls count agent tool calls, which can bundle multiple studio invocations. Errors count failed studio invocations. Retain failed trials even if a log is incomplete and usage cannot be computed. The image is noisy at four samples. This study tests deterministic delivery of a requested revision. Initial creation, surprise revisions, visual preference and competitor comparisons remain separate tests.
