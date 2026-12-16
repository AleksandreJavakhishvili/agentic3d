# Motion reports in two fresh agent tasks

Four isolated sessions used the same model. Each pair received the same brief except for the output directory. The baseline used 28e1e4e. The repeat included SDK summaries, an SDK usage hint and support sample counts. Both repeat agents used the summary. Each generator prints its own evidence.

| Task | Seconds | Tool calls | Cached input | Uncached input | Output | Total |
|---|---:|---:|---:|---:|---:|---:|
| [Feeder before](feeder/before/usage.json) | 59.754 | 7 | 149,326 | 19,161 | 2,027 | 170,514 |
| [Feeder after](feeder/after/usage.json) | 41.175 | 5 | 104,724 | 16,135 | 1,320 | 122,179 |
| [Robot before](sway/before/usage.json) | 69.222 | 8 | 164,753 | 16,981 | 2,486 | 184,220 |
| [Robot after](sway/after/usage.json) | 52.552 | 5 | 97,403 | 12,672 | 1,665 | 111,740 |

Total tokens fell from 354,734 to 233,919 (34.1%). Summed agent time fell from 128.976 to 93.727 seconds (27.3%). These totals include cached tokens and agent tool time. They do not measure billing or parallel wall time. Each condition ran once. Agent choices varied, including an extra support simulation with assumed mass in the first feeder session. The robot baseline used a tighter geometry tolerance. These results do not isolate causality or compare engines.

The [feeder brief](feeder/before/brief.txt) changes the second stroke from 110 to 88 mm. The [robot brief](sway/before/brief.txt) scales second-squat displacement to 72%. Each pair delivered identical GLB bytes. The [checker](check.mjs) re-exports each scene, compares the files and uses independent Three.js playback at 1,441 times per clip with source-key checks. Peak link gaps were below 0.009 mm. A separate engine audit checked robot support at four rates and found a minimum margin of 6.78 mm or greater. These [sampled results](scores.json) do not establish continuous bounds.

Run from studio with dependencies and the rigid runtime built. Regeneration uses the current SDK. Usage records come from the original isolated sessions via tools/agent-cost.mjs.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
for dir in benchmarks/reports/*/*/; do node --import tsx "${dir}generate.mjs"; done
node --import tsx benchmarks/reports/check.mjs
```

## Recovering from a rejected edit

[Recovery script](recovery.mjs) · [Detailed results](recovery.json)

Run `node --import tsx benchmarks/reports/recovery.mjs` from studio after the independent checks above. This scripted regression reuses both tasks. It collects no new agent usage measurements.

The initial candidate measured the original motion. The second candidate met the travel ratio but missed six source keys per tracked center because the default fade tapered the correction near each end. With `retryWithoutFade: true`, the third attempt applied the same gain uniformly and rechecked the delivery. Each file matched its independently checked counterpart byte for byte.

| Tracked center | Peak error with fade, mm | Peak error after retry, mm |
|---|---:|---:|
| Robot body | 0.064177 | 0.00000916 |
| Feeder carriage | 0.614560 | 0.00000611 |

The tolerance was 0.01 mm at original keys. These values measure center displacement error. Joint gaps and support margins are separate checks. The script also records all three axis ranges from a single excursion per window.

## Checking every integer rate

[Reproduction script](sweeps.mjs) · [Measured results](sweeps.json) · [Agent API](../../docs/CHARACTERS.md#check-a-range-of-observation-rates)

Each row checks the delivered motion at every requested integer observation rate from 24 through 239 Hz. Bake fps determines the frequency of exported keys. Observation Hz determines the grid used for estimating acceleration and reactions. The test uses peak-to-peak travel and source-key comparisons alongside the support requirement.

| Motion | Bake fps | Required margin (mm) | Lowest measured margin (mm) | Failed grids out of 216 |
|---|---:|---:|---:|---:|
| Robot, 2.5 s | 96 | 18 | 17.472 | 2 |
| Robot, 2.5 s | 192 | 24 | 24.650 | 0 |
| Feeder, 2 s | 72 | 15 | −2.488 | 147 |
| Feeder, 2 s | 192 | 15 | 15.292 | 0 |

The 96 fps robot passed at 24, 48, 120 and 239 Hz. The range caught a failure at 235 Hz and prevented delivery. The denser robot export reproduced the [validated timing example](timing/README.md) byte for byte. The robot uses the rotating body mass model from the sway benchmark. The feeder is a simplified test with a 1 kg moving carriage as its only load, four fixed pads and no motor forces. It keeps the same duration at both bake rates. The [revision test](../../tests/support-rates.test.ts) verifies that an unsuccessful attempt leaves the saved scene untouched.

With timing locked, a single `fit_excursion` request can now select the first passing rate. The feeder starts at 72 fps with a 192 fps ceiling. Two initial attempts correct the travel ratio and pose comparison. The next six attempts use the same solved controls.

| Bake fps | 72 | 96 | 120 | 144 | 168 | 192 |
|---|---:|---:|---:|---:|---:|---:|
| Failed grids out of 216 | 147 | 117 | 86 | 55 | 25 | 0 |

The automatic delivery matches the direct 192 fps export byte for byte. This search costs more than specifying a known passing rate. It lets the agent set a ceiling and an attempt budget when the passing rate is unknown.

The results concern these encoded motions and mass assumptions. The observations share an evaluator and are finite samples. They do not establish real-world stability or a universal minimum bake rate. Run from studio after building the rigid runtime.

```sh
AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/reports/sweeps.mjs
```

### Checking a previous failure first

[Reproduction script](retry-cost.mjs) · [Individual measurements](retry-cost.json)

The two-second feeder edit above took eight attempts in each mode. With `retryFailedRateFirst: true`, the 72 fps attempt identified a margin failure at 239 Hz. The next four exports each failed a fresh check at that rate. The 192 fps export passed that check and all 215 remaining rates. Both modes produced the same 54,576-byte GLB and the same final audit.

| Search mode | Support grids evaluated | Support samples | Median elapsed |
|---|---:|---:|---:|
| Full range per candidate | 1,296 | 339,552 | 6.36 s |
| Previous failure first | 436 | 115,092 | 2.26 s |

Measured on Apple M5 Max, Node 24.22.1. The script warms up the edit without support checks, then alternates the order of four paired runs in one process. Elapsed time covers the full SDK edit including export and verification. The measured 2.81× speedup applies to this edit. Savings depend on failures recurring at the same rate. Neither agent token costs nor other engines were measured.

Run from studio with the rigid runtime built.

```sh
AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/reports/retry-cost.mjs
```
