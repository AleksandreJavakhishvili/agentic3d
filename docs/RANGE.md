# Range 72

Use Node and Rust with the repository prerequisites. From studio run

```sh
npm run rigid:build
node --import tsx examples/crash.ts
node --import tsx tools/check-range.ts
```

Open ../Crash/index.html in Chrome. The check runs the packaged HTML with networking disabled. It drives through three lanes, compares displayed telemetry after replay and checks for browser errors. The keyboard and pointer controls are available without an agent.

| Input | Action |
|---|---|
| 1, 2, 3 | Reset on the wall, loose blocks or offset post lane |
| W, S | Drive forward or reverse |
| A, D, Space | Turn left, turn right, brake |
| Drag, C | Orbit or cycle cameras |
| T, V, R | Toggle slow motion, replay the current input recording, restart |

## Authoring and simulation

Agents author a parametric assembly with shapes and materials. [Solara](../examples/solara.ts) uses [attachVehicleArt](VEHICLE-ART.md) to adapt the same geometry to a miniature track. To reproduce that separate two-gate game run `node --import tsx examples/package-solara.ts` and open ../Coupe/Drive/index.html.

The [range packager](../examples/crash.ts) scales the visual assembly to a 2.6 m wheelbase and derives axle positions. Range uses SI units internally. The [range simulation](../examples/crash-sim.ts) uses Rapier WASM with four raycast wheels, two chassis boxes, continuous collision detection and a fixed 120 Hz clock. This standalone example has its own controller. Canal Sprint uses the shared Agentic3D vehicle kernel. Controls, reset and replay belong to the browser host. The recording lives in memory until reset.

The game sums front contact impulses above a per-step noise threshold and uses an impulse-weighted point for deformation. The [Rust kernel](../portable/rigid/src/crush.rs) receives an impulse J and a mass approximation m. It allocates a fraction of J²/(2m) to plastic work. For current depth p, yield force F and hardening k it solves

```text
work = (F + k p) d + k d²/2
```

The increment d stops at the remaining depth limit. A distance-weighted displacement and folds deform the current vertices. The game shortens the collision box for subsequent ticks and shifts the front wheel graphics. Rapier solves rigid response independently. Work is a game estimate, using total vehicle mass and illustrative material values. A single front region cannot resolve structural load paths, side or rear damage, panel separation or independent suspension failure. The visual mesh can intersect the wheels under heavy crush. No crashworthiness or injury conclusions can be drawn.

The SDK exports `crushZone` for independent use. Pass a Float32Array of local XYZ positions in metres and a zone specification. Each impact takes impulse in N·s, mass in kg, a local contact point and a unit inward vector. Recreate the zone to reset. [Tests](../tests/crash.test.ts) exercise successive impacts, energy saturation, locality and native/WASM agreement. Verify new designs at rest and in motion before trusting fit.

## Another interactive assembly

Run `node --import tsx examples/ringside.ts` for ../Ringside/index.html and its editable scene.json. Drag or move the pointer, use arrows, Home to center, or Space to toggle motion. The original 383-part boxer scene uses real mesh parallax and procedural idle poses. It does not simulate punches.
