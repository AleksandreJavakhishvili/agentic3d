# Revising a playable game twice

Four fresh agents edited Switchline. Each received [the initial brief](brief.txt) and then [a surprise change](revision.txt) in the same session. The second edit had to start from the first corrected route. Both updated agents used `winningInputs:"base"`, confirmed by the returned `inputsRevision`. The old build was e1036d1. Both builds used the same WebAssembly player.

| Two agents per build, means | Prior | Updated |
|---|---:|---:|
| Both deliveries passed | 2/2 | 2/2 |
| Studio calls per project | 5 | 5.5 |
| Total tokens including cached input | 85,710 | 100,538 |
| Uncached input | 5,153 | 5,625 |
| Output tokens | 811 | 809 |
| Active seconds | 30.26 | 29.42 |
| Second task seconds | 12.31 | 11.07 |

[Raw measurements](results.json) show a 17.3% increase in total tokens. One updated agent made an extra inspection on the first task. Both versions needed two calls for the second task. With two trials per version run in sequence, the timing difference cannot establish a speedup. The demonstrated benefit is that a later edit can recover verified controls even after losing the exported replay.

## Reproduce

Build both native binaries with web-export enabled and build the release web_player example as in the [native guide](../../native-agent/README.md). Keep the prior executable separate. From the studio root run

```sh
AGENTIC3D_BASELINE=/absolute/path/to/prior node benchmarks/rematch/setup.mjs --turn
node benchmarks/rematch/setup.mjs --turn
```

For each printed home, replace HOME in the brief and send to a fresh agent at medium effort. Once it finishes, record `wc -l < "$home/calls" > "$home/first-count"` before sending the revision. Preserve the two-turn session log locally. Run the checker with all four home and log pairs in setup order.

```sh
node benchmarks/rematch/check.mjs --turn "$h1" "$log1" "$h2" "$log2" "$h3" "$log3" "$h4" "$log4"
```

The checker compares saved and exported scenes, searches candidate turn changes in tie order using native replay, checks all 415 controls and regenerates HTML and PNG bytes. It checks the obsolete route loses and the corrected route wins in offline Chrome with CPU rendering, then restores the previous scene on a database copy. Turn one moved 16 ticks earlier then another three ticks earlier. Wins occurred at ticks 410 and 413.

## First edit guidance

[Four new trials](guide.json) compared af188cc against a shorter catalog with a valid named part edit. The scoped help response shrank from 2,414 to 2,211 bytes. Both revised agents requested the full deliver schema before the first edit. Across two projects per version, mean tokens increased from 80,096 to 87,029. Both groups passed all checks. This sample gives no evidence that a part edit example alone reduces discovery calls. The checker now records turn token deltas from cumulative session counts.

[Four more trials](fields.json) compared the same af188cc baseline with a complete game delivery example and limits. Both groups made four and five calls respectively across their two projects. Median project tokens were 80,034 before and 80,836 after (+1.0%). Median active time was 29.11 and 29.54 seconds. All passed. The examples clarify the API but neither experiment demonstrated a saving. The checker records operation names and requires exactly one successful edit in each task.

## Reopening a project

Run `node benchmarks/rematch/reopen.mjs --turn` after building the native web-export host and WebAssembly player. No agent logs are needed. The test saves two different winning revisions, removes the temporary export tree and recovers both games using only the database. It checks HTML hashes, preview bytes, controls, winning ticks and the current revision. Switchline finished at ticks 410 and 413. Compact JSON arguments for replay plus export measured 311 bytes per revision using explicit runs and 67 bytes using saved controls. This 78.5% reduction excludes protocol overhead, responses and agent context. It does not measure billed cost.
