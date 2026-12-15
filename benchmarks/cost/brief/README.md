# Radio authoring trial

Two fresh agents on the same model independently authored one Compose script each. The guide agent was directed to read docs/COMPOSE.md and given its import path. The inline agent received stdout from `npm run -s brief -- benchmarks/cost/brief/inline/make.ts`. Neither saw images or ran code. Both had a soft 1,400-token script target and were asked to use Metal, automatic exposure and default save settings.

> Create a premium miniature tabletop radio, rounded midnight-blue enamel cabinet, contrasting perforated cream speaker grille on the left, two ridged brass knobs on the right, a recessed tuning scale with orange needle, arched leather carry handle with brass ends, and rubber feet touching a pale seamless floor. Front three-quarter view from slightly above, entire product clearly visible, soft studio lighting and convincing shadows. No text. Use simple procedural geometry.

| Guide | Inline starter |
| --- | --- |
| ![Round grille](guide/result.png) | ![Rectangular grille](inline/result.png) |

| Agent | Calls | Uncached | Cached | Output | Total | Weighted | First run |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Guide | 2 | 4,709 | 30,670 | 1,496 | 36,875 | 0.015256 | Passed |
| Inline | 1 | 3,730 | 19,334 | 1,306 | 24,370 | 0.0121934 | Failed |

The coordinator ran the original scripts against e1e8465. The guide scene contained 502 parts. The inline scene had 728, including 559 thin discs depicting speaker perforations. It hit the old 512-part limit. The right image is from re-running the unchanged submission after extending static primitive capacity. Both designs simulate holes with dark geometry. These are visual studies, unsuitable for manufacturing as perforated panels.

The inline artist used 33.9% fewer total tokens and 20.1% less at the [illustrative weights](../README.md#agent-usage) of 1, 0.1 and 5 per million. Cache states differed. The totals cover isolated authoring tasks including supplied context and tool replies. They exclude coordination, starter generation, rendering and engineering time. This single pair includes a failed first attempt and cannot demonstrate a general cost or quality advantage. The guide and starter now also document the capacity limits.

Run from studio. The first two commands replace the saved scenes and images. The last checks image dimensions and verifies every mesh node ID after GLB export and reimport.

```sh
(cd benchmarks/cost/brief/guide && node --import tsx make.ts)
(cd benchmarks/cost/brief/inline && node --import tsx make.ts)
node --import tsx benchmarks/cost/brief/check.ts
```
