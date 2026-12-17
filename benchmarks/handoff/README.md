# Recovering a game after a handoff

The project contains two verified recordings followed by two drafts with different material edits. The setup removes every exported file before the agent receives the project. The [first task](brief.txt) asks for the newest verified release. The [surprise revision](revision.txt) moves one obstacle on top of the latest draft while preserving both material edits. It requires the minimum change to one button press in the recovered recording.

## Results

Eight fresh agents used the same model and medium effort. Each completed both tasks. The [first round](results.json) ran the prior build first. The [repeat](repeat.json) reversed build order. Each build had four agents across both rounds.

| Median per two-task project | ab42cc7 | Updated Rust host |
|---|---:|---:|
| Studio calls | 10 | 7 |
| Failed calls | 2 | 0 |
| Active time | 42.02 s | 32.56 s |
| Total tokens | 150,097 | 117,033 |
| Uncached input | 5,942.5 | 5,366.5 |
| Output | 1,091.5 | 741 |

Every baseline agent tried exporting two drafts before finding the most recent win. History now identifies recorded wins, and a delivery can use controls from an earlier revision without replacing the draft. The recovery task alone went from five calls to three for every agent. Across both tasks median tokens fell 22.0% and median time fell 22.5%. These small trials cover one game. They measure both changes together and cannot isolate their individual effects or predict other workloads.

All eight agents recovered revision 3, retained both later material edits, and saved revision 6. The first press moved from tick 135 to 145. Both routes won at tick 422 in their own scenes. HTML and PNG hashes matched across builds for each revision. The checker ran all 16 requested exports and four extra baseline previews in offline Chrome.

## Reproduction

Use the native [web-export build](../../native-agent/README.md), a release WebAssembly player, Chrome and the studio dependencies. Save the native executable from ab42cc7 separately. From the studio directory run

```sh
AGENTIC3D_BASELINE=/absolute/path/to/ab42cc7 node benchmarks/handoff/setup.mjs --nearest
node benchmarks/handoff/setup.mjs --nearest
```

Each setup prints two independent project directories. Give each fresh agent the same brief with HOME replaced by its directory. Use medium effort, run the two agents per build concurrently, and wait for both to finish. Record the call boundary with `wc -l < "$home/calls" > "$home/first-count"` before sending the surprise revision to each original session. Use the resulting local home and log pairs in baseline-first order, even when testing the updated build first.

```sh
node benchmarks/handoff/check.mjs --nearest "$h1" "$log1" "$h2" "$log2" "$h3" "$log3" "$h4" "$log4"
```

The checker requires zero successful edits during recovery and one during revision, with ten calls and three minutes per task. It opens database copies, compares complete scenes and enumerates single-press shifts using native playback. It checks saved wins and compares the expanded replay controls to the first winning solution. It also regenerates the HTML and PNG, runs the obsolete and corrected paths offline in Chrome, and restores the previous draft. Extra matching exports from previews get checked too. Token counts include cached context and failed attempts. Time sums active task durations and excludes the gap between messages.
