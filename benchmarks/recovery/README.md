# Recovering a winning replay after a revision

The [brief](brief.txt) changes a playable game. Moving one gate makes the supplied 560-tick recording lose. Agents must preserve every other scene field and control, find the midpoint of the widest winning interval, leave one new revision current and produce an offline game, preview, project and replay.

Each round launched four fresh medium-effort sessions concurrently on one machine in prior, updated, updated, prior order. All used the same model and indexed CLI help. Agents could call only the wrapper and received the same three-minute budget and ten-invocation limit. The baseline is commit 623bcc9. Both builds can solve the task. The updated version can [retime the action during delivery](../../native-agent/README.md#recover-a-winning-recording-after-an-edit).

## Results

All 12 sessions passed with no failed commands or manual fixes. Each pair below gives prior / updated medians for two sessions per arm per round. Total tokens include cached input.

| Round | CLI calls | Total tokens | Uncached input | Output | Elapsed seconds |
|---|---:|---:|---:|---:|---:|
| [Initial hint](initial.json) | 5 / 5 | 70,287 / 70,041.5 | 4,128 / 4,031.5 | 568.5 / 574 | 23.769 / 24.063 |
| [Explicit midpoint hint](final.json) | 5 / 3 | 69,837.5 / 45,214.5 | 4,017.5 / 3,305.5 | 531.5 / 641 | 22.473 / 21.993 |
| [Repeat](repeat.json) | 5 / 3 | 70,221 / 44,999 | 4,135.5 / 3,255 | 527.5 / 460 | 22.056 / 16.913 |

The initial hint described a winning press search. Neither updated agent used it. The revised help explains the midpoint rule, original input format and returned timing fields. All four updated agents across the last two rounds went directly from help and inspection to edit. The prior sessions also requested argument definitions and ran time_action. The repeat included a change to compact metadata, which the indexed sessions never saw.

Pooling the last two rounds gives four sessions per arm. Median total tokens fell 35.5% (69,840 to 45,078), uncached input fell 18.9% and time fell 12.6% (22.287 to 19.480 seconds). Output rose 1.7% (531.5 to 540.5). Most savings were cached input. The session records reported zero reasoning tokens. No pricing or billing data was collected. Timing varied substantially between rounds. This tests one known action range on one game and one model. Finding an unknown route, changing several actions and authoring the game from scratch remain unmeasured.

![Corrected winning frame from the repeat](preview.png)

## Verification

The checker enumerates all 141 possible starts with replay_game, independently of the timing solver. Only 330–371 win. It checks the original loss, all 560 control ticks, full original and revised scene equality, the new win, byte-identical regenerated HTML and PNG and undo on a copy. The [browser test](../../tools/web-player-parity.mjs) also plays both recordings on the edited HTML from export_game. The CPU preview matched Chrome at tick 483. No visual preference was measured.

## Reproduction

Build commit 623bcc9 in a separate checkout with the same release flags. Set AGENTIC3D_BASELINE to its absolute executable path. Use one shared WebAssembly player for both arms.

```sh
cargo build --locked --release --manifest-path native-agent/Cargo.toml --features web-export
cargo build --locked --release --manifest-path native-agent/Cargo.toml --target wasm32-unknown-unknown --example web_player --features web-export
node benchmarks/recovery/setup.mjs
```

Substitute each printed directory for HOME in the brief. Run a fresh agent per directory with no inherited thread. Preserve failed sessions. The POSIX wrapper relies on cooperating agents. It logs command names and exit codes, with no OS isolation. Keep complete single-turn session logs private. Pass the home and corresponding log pairs in launch order.

```sh
node benchmarks/recovery/check.mjs HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```

## Unknown press and range

The [Prism Lock brief](nearest.txt) moves an instance and requires the smallest possible timing change. Agents receive the original controls. They must identify the affected press and determine the timing without a supplied range. [Nearest recovery](../../native-agent/README.md#find-the-nearest-winning-press-automatically) tests the scene in Rust. Both arms can already search explicit ranges and deliver a verified win.

Four new medium-effort sessions ran concurrently in each round with the same indexed CLI setup, model, launch order and limits as above. Here the baseline is commit 8ca6f72. Each cell gives the median for two prior / two updated sessions, including unsuccessful commands.

| Round | CLI calls | Total tokens | Uncached input | Output | Elapsed seconds |
|---|---:|---:|---:|---:|---:|
| [Nearest solver](nearest.json) | 6.5 / 4 | 88,280 / 56,396 | 4,178.5 / 3,365 | 585 / 489.5 | 27.040 / 20.063 |
| [Solver and placement lookup](placements.json) | 6.5 / 3 | 88,411.5 / 44,998 | 4,202.5 / 3,257 | 659.5 / 459 | 28.922 / 18.863 |

All eight sessions succeeded. Each baseline pair included one rejected time_action invocation followed by a successful retry. The first two updated agents searched for coral, then read its instance by JSON pointer. Adding instance IDs and prefab names to search let both updated agents in the next round finish with help, inspect and edit. In that round median total tokens fell 49.1%, uncached input fell 22.5%, output fell 30.4% and elapsed time fell 34.8%. Most of the token difference was cached input. Small concurrent samples on one game cannot establish general savings or a billing advantage.

The checker independently replays all shifts from −14 to +14 ticks for each press. Only shifting the first press from 121 to 135 wins in that set. It compares all 468 directional and button samples, verifies the original failure, checks the edited source, regenerates the package and restores the original. All eight HTML hashes matched. The browser test replays the revised scene with both recordings. Chrome's CPU rendering matched the native preview at tick 422.

![Prism Lock after recovering the first action](prism.png)

Repeat the setup above using the new baseline, the nearest brief and these commands.

```sh
node benchmarks/recovery/setup.mjs --nearest
node benchmarks/recovery/check.mjs --nearest HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```

## Steering around a moved beam

In [Switchline](../../examples/switchline.json) the player moves through three finite gates. The [brief](turn.txt) moves the middle hazard into the route. There are no button presses. Agents must move a single direction change by the smallest number of ticks, breaking ties by first turn and then earlier start. The old controls lose at tick 214.

The baseline, 4fb7599, already supports finite beams and the same WebAssembly player. The updated Rust host adds [turn recovery](../../native-agent/README.md#recover-a-turn-after-moving-an-obstacle). Two rounds each launched four fresh medium-effort sessions with indexed help, the same model and the same prior, updated, updated, prior order. Both groups could use scripts to call the CLI up to 200 times in three minutes. This permits exhaustive verification on the baseline. No other project access was permitted.

Each cell shows prior / updated medians. All eight deliveries passed and all CLI commands succeeded.

| Sessions | Total tokens | Uncached input | Output | Elapsed seconds |
|---|---:|---:|---:|---:|
| [First](turn.json) | 75,288.5 / 58,860.5 | 5,501.5 / 4,158.5 | 737.5 / 500 | 29.937 / 22.102 |
| [Repeat](turn-repeat.json) | 75,176.5 / 46,723.5 | 5,418 / 4,084 | 711 / 479.5 | 28.695 / 17.990 |
| Pooled | 75,288.5 / 52,602.5 | 5,474 / 4,095.5 | 720.5 / 488.5 | 29.331 / 19.996 |

Across four sessions per arm, median total tokens fell 30.1%, uncached input fell 25.2%, output fell 32.2% and time fell 31.8%. Median agent tool calls fell from 5 to 3.5. CLI invocations ranged from 66 to 127 on the baseline and were four on every updated run. One agent tool call can run a loop. The Rust host tested 121 shifted candidates internally and independently verified the chosen recording before publishing. Baseline scripts could prune later turns when the game ended early. These results measure the whole revision workflow, including repeated CLI startup, on one machine. The samples are small and unpriced.

The checker runs all four boundaries at every shift from −16 to +16. Two changes win, moving turn 1 earlier by 16 or turn 2 later by 16. The tie rule selects turn 1 at tick 70. The checker compares all 415 input samples and every scene field, regenerates HTML and PNG, replays the exported controls and restores the original revision. All eight HTML files were byte-identical. Chrome reproduced the original failure and the winning frame at tick 410 with zero mean channel error using the CPU viewport.

![Winning frame after correcting the first turn](switchline.png)

Use the reproduction instructions above with baseline 4fb7599, the turn brief and these commands.

```sh
node benchmarks/recovery/setup.mjs --turn
node benchmarks/recovery/check.mjs --turn HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```

## Finding and revising a glass panel

The [brief](panel.txt) identifies the coupe’s glass by appearance and asks for a change to the third loft section. It supplies the winning controls and the source-coordinate adjustment. Agents must discover the part ID, asset ID, current value and edit syntax. They get no path or example command. Each round uses four fresh medium-effort sessions, two per build in prior, updated, updated, prior order, with identical indexed help scopes. Each has three minutes and ten CLI calls.

The checker compares every field in the saved and delivered scenes with an independently edited fixture. It requires a single new revision and one export, unchanged controls, a win at tick 264 with score 2, a changed preview, identical regenerated HTML and PNG hashes and exact restoration of the original scene. It retains failed sessions. Only aggregate usage counters, tool names, exit codes and artifact hashes leave the private session directories.

| Change | Total tokens | Uncached input | Output | Seconds | CLI calls |
|---|---:|---:|---:|---:|---:|
| [Numeric edits](panel.json), 244ee09 → bcdb3b8 | 140,868 / 121,581 | 5,980 / 5,409.5 | 1,265 / 950 | 48.121 / 38.923 | 10 / 10 |
| [Shape discovery](panel-find.json), bcdb3b8 → ee54d65 | 108,749.5 / 71,033.5 | 5,212 / 4,459.5 | 869.5 / 743.5 | 34.976 / 26.954 | 8 / 5.5 |
| [Both changes](panel-combined.json), 244ee09 → ee54d65 | 151,484 / 63,717 | 6,441.5 / 3,899.5 | 1,779.5 / 672.5 | 62.123 / 25.511 | 10 / 5 |

Cells show prior / updated medians within each round. All 12 sessions passed without manual repairs and produced byte-identical HTML and preview PNGs. In the first round, both agents on the numeric-edit build still needed all ten calls. In the second round, searching linked shape controls reduced median calls from 8 to 5.5. In the direct comparison one agent finished with help, a search and one edit.

The direct comparison used 57.9% fewer total tokens including cache hits, 39.5% fewer uncached input tokens and 62.2% fewer output tokens. Median elapsed time fell 58.9%. These are small samples. The prior sessions took 37.158 and 87.087 seconds, including one rejected inspection in the longer session. Both updated sessions (21.984 and 29.037 seconds) beat the faster prior session on time and total tokens. The identical outputs establish preservation of the requested edit on this fixture. No inference about visual improvements, billed cost or other tools follows from this test.

Use the [reproduction procedure](#reproduction) with the two builds in the desired row, the same player for both and [panel.txt](panel.txt). Use the benchmark scripts from the revision containing this report, even when testing historical binaries. The SDK builds the initial fixture outside the measured sessions.

```sh
node benchmarks/recovery/setup.mjs --panel
node benchmarks/recovery/check.mjs --panel HOME1 LOG1 HOME2 LOG2 HOME3 LOG3 HOME4 LOG4
```
