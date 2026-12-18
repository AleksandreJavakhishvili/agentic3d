# Tabletop clocks from scratch

Four fresh agents worked in parallel on the same [brief](brief.txt), followed by an [unannounced revision](revision.txt). The CLI builds differ in their handling of qualified asset references and dotted edits. Neither shortcut was required. Agents received syntax guidance and no clock model. All chose one refinement before the revision.

| Both turns, medians | ab651c3 | 5cc6a25 |
|---|---:|---:|
| Completed | 2/2 | 2/2 |
| Total tokens including cached input | 117,424 | 111,245 |
| Uncached input | 5,824 | 5,733 |
| Output | 2,035.5 | 2,032.5 |
| Active seconds | 63.16 | 64.63 |

Median total tokens fell 5.3% and active time rose 2.3%. The first pair used more time and tokens on the newer build. The second used less of both. Two sessions per build cannot establish a general advantage. Billing is unknown. [Raw measurements](results.json) include a failed replace on run 1 due to omitted rounded box dimensions. No artist needed human repair.

| Run | Initial | Revised |
|---|---|---|
| 1 · earlier | ![1 teal](run-1/first.png) | ![1 red](run-1/revised.png) |
| 2 · newer | ![2 teal](run-2/first.png) | ![2 red](run-2/revised.png) |
| 3 · newer | ![3 teal](run-3/first.png) | ![3 red](run-3/revised.png) |
| 4 · earlier | ![4 teal](run-4/first.png) | ![4 red](run-4/revised.png) |

Two blind agent reviewers saw both stages in opposite orders. They split on runs 1 and 2. Both favored run 4 over run 3, citing smoother enamel and reflections. Both saw grain and rough edges. The artists chose different materials and lights on the same renderer. The visual result cannot isolate the CLI changes.

## Checks and reproduction

Run `node benchmarks/dial/replay.mjs` with the current release CLI. The replay uses smooth to reproduce the earlier 16-sample studio filter. For the original settings and private audit, set AGENTIC3D_REPLAY to the absolute path of the 5c7254d release CLI. See the [later preview comparison](../dial-light/README.md). After this study, the Rust authoring tools began filling omitted rounded box dimensions from the corresponding shape size. The script removes only identical dimensions, reopens the saved scenes and checks both PNG and GLB hashes. On these eight documents, removing 132 duplicate vectors reduced compact JSON from 51,569 to 48,139 characters. The agent sessions predate that change.

To repeat the original trial, use the [session setup](../asset-paths/README.md#reproduction) with ab651c3 as baseline and 5cc6a25 as candidate. Run `node benchmarks/dial/setup.mjs` once and substitute the four directories into the brief. Record the engine call count before sending the revision. The local mapping has the same format as the import study. Run `node benchmarks/dial/check.mjs LOCAL.json` in a disposable checkout to record the scene and render files. The archived runs used revisions 4 and 5 after one refinement each.

The audit checks the time and call limits, inspection of the final PNG of each turn, GLB validity, exact replay and undo on a database copy. It compares every scene field except the shell color and hand poses. These clocks face negative Y. In glTF's XY plane the vectors from the cap or hub bounds center to each hand's bounds center point at 305° and 60°, then 250° and 120°, clockwise from vertical within 0.1°. This checks hand placement and leaves detailed fit and surface quality to visual review.
