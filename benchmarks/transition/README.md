# Studio filtering above 16 samples

The studio filter used to drop its wide diffuse pass, matte coverage estimate and rough metal smoothing together at 17 samples. The new filter tapers the wide pass and coverage estimate as samples increase. It keeps smoothing eligible rough metals. CPU and Metal now share the same guide rule for subpixel nonpigmented grain at every sample count. This guide change also affects other guided modes and adaptive edge detection.

| Metal at 17 samples, seed 0 | a2f907f | Updated |
|---|---|---|
| Character | ![Earlier character](hop-metal-old17-0.png) | ![Updated character](hop-metal-new17-0.png) |
| Clock | ![Earlier clock](clock3-metal-old17-0.png) | ![Updated clock](clock3-metal-new17-0.png) |

Two blind agent reviewers saw these pairs in opposite orders. Both preferred both updated frames for cleaner edges and lower grain. These two selected scenes do not establish a general visual preference.

## Measurements

The [raw results](results.json) compare fixed budgets on [12 scenes](../dial-light/README.md) with paired seeds 0 and 89. The target is an independent unfiltered 512-sample CPU render with split sampling and seed 7431. The target still contains noise. The shared [scorer](../gloss/metrics.mjs) computes RGB root mean square error on 8-bit PNGs. Edges have at least one reference channel changing by more than 32 from the left or upper neighbor. The scenes were used to tune the filter.

Each percentage is the median of per-frame error reductions at equal sample counts relative to a2f907f. Counts include even tiny differences. Only Metal was measured above 32 samples.

| Samples | Lower whole-frame error | Median reduction | Lower edge error | Median edge reduction |
|---:|---:|---:|---:|---:|
| 17 | 37/48 | 2.95% | 39/48 | 2.74% |
| 24 | 45/48 | 2.21% | 45/48 | 1.98% |
| 32 | 46/48 | 1.43% | 44/48 | 1.35% |
| 48 | 23/24 | 0.76% | 22/24 | 0.67% |
| 64 | 24/24 | 0.38% | 22/24 | 0.43% |

On the character, raising the budget from 16 to 17 samples previously increased edge error by 31.89–35.77%. It now lowers edge error by 0.43–1.33% against the same 16-sample baseline. At equal 17-sample budgets, both bird scenes regressed in whole-frame error by 0.55–1.05%. Three pendant frames regressed by less than 0.001%. More samples do not guarantee a better individual frame.

## Reproduction

Build the native release CLI at a2f907f and at the current revision with the same settings. On macOS use the following from each checkout.

```sh
(cd native-agent && CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 cargo build --release --locked --features web-export,metal)
```

From the updated repository with npm dependencies installed, use a clean .local/dial-light cache. Reference images are reused if present.

```sh
export COMPARE_DIAL=1
base=/absolute/path/to/a2f907f/native-agent/target/release/agentic3d
node benchmarks/gloss/render.mjs reference
BACKEND=cpu AGENTIC3D_CANDIDATE="$base" node benchmarks/gloss/render.mjs studio old17 old24 old32
BACKEND=cpu node benchmarks/gloss/render.mjs new17 new24 new32
BACKEND=metal AGENTIC3D_CANDIDATE="$base" node benchmarks/gloss/render.mjs studio old17 old24 old32 old48 old64
BACKEND=metal node benchmarks/gloss/render.mjs new17 new24 new32 new48 new64
node benchmarks/transition/report.mjs >benchmarks/transition/results.json
```

## Render cost

For the 512×512 second rover at 32 samples, median complete CLI time moved from 160.6 to 161.5 ms on [Metal](metal.json) and 2687.6 to 2595.8 ms on [CPU](cpu.json). Each backend had one warm-up pair and eight measured pairs in alternating order. One scene on one machine cannot establish a general speed improvement.

```sh
unset COMPARE_DIAL
for backend in metal cpu; do
  AGENTIC3D_BASELINE="$base" BACKEND=$backend node benchmarks/backdrop/time.mjs
done
```
