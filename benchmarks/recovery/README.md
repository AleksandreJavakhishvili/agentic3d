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
