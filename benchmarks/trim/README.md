# Can agents find the curved strip tool?

All six agents using 8d2db3b found the wrap shorthand through the native CLI. The [brief](brief.txt) named neither the tool nor its syntax. Six agents using e707c62 had the same rover, compact index, call limit and three-minute deadline. The earlier build required custom geometry. All sessions used fresh agents of the same model at medium effort. The agents worked in parallel within each round.

| Measurement | Previous | With wrap |
|---|---:|---:|
| First round, median total tokens | 173,637.5 | 133,919 |
| First round, median elapsed time | 55.33 s | 41.28 s |
| All rounds, median total tokens per attempt | 184,904.5 | 133,705.5 |
| All rounds, valid inspected bundles within call limit | 5/6 | 6/6 |
| All rounds, passes including deadline | 2/6 | 2/6 |
| All tokens including failures per on-time pass | 533,660.5 | 389,829.5 |

The first round used 22.9% fewer median tokens and took 25.4% less median time. There were only two sessions per build in that round. In each repeat every session had a gap of more than 16 minutes between log events. The cause is unknown. We counted all eight deadline failures and retained their tokens. No aggregate speed claim follows from these runs. Cached input counts toward total tokens. Billing is unknown.

[First round](initial.json) · [First repeat](repeat.json) · [Second repeat](third.json)

## Blind review of the first round

| Earlier build 1 | With wrap, both runs | Earlier build 2 |
|---|---|---|
| ![Prior 1](prior1.png) | ![Wrap](candidate.png) | ![Prior 2](prior2.png) |

Two reviewers saw pairs in opposite orders without engine labels. Both tied the first pair and preferred the new image in the second for clarity. The second earlier agent chose random sampling without denoising. The other three used paired sampling with smooth denoising. This confounds any comparison of geometry by eye. Neither reviewer could confirm the hidden rear bend from the fixed view.

## Checks and failures

The checker requires one new revision, at most 12 CLI calls, at most 180 seconds, unchanged original parts and scene settings, and two porcelain pieces. It validates bundle hashes, final image inspection and size, samples, glTF validity, connected triangles and paired edges. It converts GLB vertices back into helmet coordinates to check widths, offsets, radial extrema and both endpoints to 0.02 mm. These are vertex checks, not a continuous contact proof. It verifies byte-identical PNG and GLB replay and undo in a database copy. Eleven projects passed those technical checks. No manual repairs counted.

One earlier agent exhausted the call allowance when its save rejected `deliver.inline:false`. The revised CLI now accepts the explicit default on scene deliveries. Replaying the failed preview geometry and file settings on a database copy produced revision 3. The original failure remains in the scores. The fix was made after these trials.

## Reproduce

Run `node benchmarks/trim/summary.mjs` for the published numbers and first-round image hashes. For new trials build the release executables at the commits above with web-export and metal on macOS. Install repository npm dependencies and run from studio.

```sh
AGENTIC3D_BASELINE=/absolute/path/to/prior AGENTIC3D_CANDIDATE=/absolute/path/to/candidate node benchmarks/trim/setup.mjs
```

Replace HOME in the brief with each printed directory in order. Give each new agent only its brief. After all four finish, pass four alternating directory and private session log paths to `node benchmarks/trim/check.mjs` in setup order. Commands in the logs include rejected calls. The calls field counts agent tool invocations, which can group multiple CLI commands. Repeat with new workspaces.
