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

## Regional deformation

Hold S from rest for a rear impact. Steer into either guardrail for a side impact. The HUD shows the depth of the most recently struck region and cumulative work across all regions. The offline check covers forward and reverse driving. The [simulation tests](../tests/crash.test.ts) also launch the vehicle sideways into each rail.

The game groups chassis contacts by the dominant local normal, projects the impulses onto each face and ignores totals at or below 650 N·s per face per tick. It tracks a separate depth for the front, back and each side. Each face uses its impulse-weighted contact point. The [Rust solver](../portable/rigid/src/crush.rs) takes the pre-step linear and angular motion, local center of mass and principal inertia. For an inward normal n, moment arm r, impulse magnitude J and closing speed v at the contact, the available energy estimate is

```text
a = r × n
inverse effective mass = 1/m + aᵀ I⁻¹ a
available = max(0, J v − J² / (2 effective mass))
```

For simultaneous impacts Rust caps the sum using the chassis kinetic energy lost to the combined projected impulse and torque impulse. Each region allocates a fraction to plastic work. For current depth p, yield force F and hardening k, the solver finds a depth increment d up to the remaining travel.

```text
work = (F + k p) d + k d²/2
```

The collision box shrinks at the affected face and retains its mass. The graphics shift the affected axle after nose or tail impacts. Rapier solves the rigid response independently. The estimated work includes energy carried away by moving targets and uses illustrative material constants. The deformation model cannot resolve structural load paths, panel separation or suspension failure. The mesh can intersect wheels under heavy crush. No crashworthiness or injury conclusions can be drawn.

## Reusing the SDK

Use `crushBody` with a Float32Array of local XYZ positions in metres and named regions. Call `impact` once per rigid step with all active regions. Give world velocities in m/s and rad/s, local center and contacts in metres, principal inertia in kg·m² and local inward unit vectors. Quaternions use XYZW order. Depth persists across impacts on the shared surface. Recreate the body to reset.

```ts
import { crushBody } from './src/sdk.js'
const panel = crushBody(new Float32Array([0, 0, 0, 2, 0, 0]), {
  edge: { inward: [0, -1, 0], yieldNewtons: 100, hardeningNPerM: 0,
    limitM: 1, radiusM: 1, fraction: 1 },
})
const result = panel.impact({
  massKg: 2, localCenter: [0, 0, 0], principalMoments: [1, 2, 4],
  principalFrame: [0, 0, 0, 1], rotation: [0, 0, 0, 1],
  velocity: [0, 3, 0], angularVelocity: [0, 0, 0],
}, { edge: { impulseNs: 2, contact: [2, 0, 0] } })
// 3 J of work and 0.03 m of deformation at the second vertex.
```

The original `crushZone` accepts a caller-supplied effective mass and estimates work from J²/(2m). Use it for isolated dents without a motion history.

## Another interactive assembly

Run `node --import tsx examples/ringside.ts` for ../Ringside/index.html and its editable scene.json. Drag or move the pointer, use arrows, Home to center, or Space to toggle motion. The original 383-part boxer scene uses real mesh parallax and procedural idle poses. It does not simulate punches.
