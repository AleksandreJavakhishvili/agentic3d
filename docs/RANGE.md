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

The game groups chassis contacts by the dominant local normal, projects the impulses onto each face and ignores totals at or below 650 N·s per face per tick. The front, back and both sides retain independent depth histories on one surface. Rust computes a separate work contribution for each contact before averaging contact positions by impulse for the dent.

For each projected impulse J, the [Rust solver](../portable/rigid/src/crush.rs) compares the pre-step and post-step velocities of the two contact points. It uses each body's own local moment arm and freezes contact geometry at the start of the step. The inward normal n points into the deforming body A.

```text
point velocity = center velocity + angular velocity × world moment arm
closing = n · (point velocity B − point velocity A)
signed loss = J × (closing before + closing after) / 2
```

The midpoint expression gives the kinetic energy loss for an isolated instantaneous impulse with fixed inertia. A moving block can gain translational and rotational energy. An ideal elastic collision has zero loss. Rust sums signed contributions for each accepted region and limits the total available energy to the nonnegative net loss across accepted regions. This prevents energy returned at one contact from being counted again elsewhere.

Each region allocates a fraction to plastic work. For current depth p, yield force F and hardening k, the solver finds a depth increment d up to the remaining travel.

```text
work = (F + k p) d + k d²/2
```

The collision box shrinks at the affected face and retains its mass. The graphics shift the affected axle after nose or tail impacts. Rapier solves the rigid response independently. The material constants are illustrative. The game estimates normal work from full-step velocities. Friction, suspension, gravity, multiple impacts within one step and omitted contact directions can influence those velocities. The deformation model cannot resolve structural load paths, panel separation or suspension failure. The mesh can intersect wheels under heavy crush. No crashworthiness or injury conclusions can be drawn.

## Reusing the SDK

Use `crushBody` with a Float32Array of local XYZ positions in metres and named regions. Call `impact` once per rigid step with all active regions. Give world velocities in m/s and rad/s, local center and contacts in metres, principal inertia in kg·m² and local inward unit vectors. Quaternions use XYZW order. Depth persists across impacts on the shared surface. Recreate the body to reset.

```ts
import { crushBody, type ImpactVelocity } from './src/sdk.js'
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

Use `impactContacts` when the rigid solver supplies both pre-step and post-step velocities. This alternative shares deformation state with `impact`. Pass one record per contact, even when many blocks hit the same region. For a stationary fixed obstacle omit `target`. For a moving target give its pre-step orientation, contact offset from its center of mass in its local frame, and both world velocity samples. The optional fourth argument is the regional impulse threshold in N·s, default zero.

```ts
// Two kilograms moving at 3 m/s capture one kilogram initially at rest.
// Both leave at 2 m/s. Of the 5 J lost by the first body, 2 J move the
// second one, leaving 3 J available for deformation.
const speed = (y: number): ImpactVelocity => ({
  velocity: [0, y, 0], angularVelocity: [0, 0, 0],
})
const collision = panel.impactContacts({
  massKg: 2, localCenter: [0, 0, 0], principalMoments: [1, 2, 4],
  principalFrame: [0, 0, 0, 1], rotation: [0, 0, 0, 1], ...speed(3),
}, speed(2), [{
  region: 'edge', impulseNs: 2, contact: [0, 0, 0],
  target: {
    localArm: [0, 0, 0], rotation: [0, 0, 0, 1],
    before: speed(0), after: speed(2),
  },
}])
// collision.regions.edge.availableJ === 3
```

Each region reports its projected impulse, centroid, initial closing speed, available joules and applied plastic work. The effective mass field describes the deforming body alone. The resultant-only `impact` method estimates loss from its pre-impact motion and the combined projected force and torque impulses. Use `impactContacts` to include target motion.

The [Rust tests](../portable/rigid/src/crush.rs) compare computed work to the reduced-mass formula over 108 isolated collision cases. [SDK tests](../tests/crash.test.ts) compare native and browser kernels for common velocity offsets, elastic rebound, spin, split contacts and competing regions.

The original `crushZone` accepts a caller-supplied effective mass and estimates work from J²/(2m). Use it for isolated dents without a motion history.

## Another interactive assembly

Run `node --import tsx examples/ringside.ts` for ../Ringside/index.html and its editable scene.json. Drag or move the pointer, use arrows, Home to center, or Space to toggle motion. The boxer scene uses [shared character builders](CHARACTERS.md) to combine 381 source parts into 351 visible objects. It uses real mesh parallax and procedural idle poses. It does not simulate punches.

## Inspecting structural response

Press B to inspect the hood and P to pause or resume. Cyan links are compressed, yellow links are stretched and red links mark failed connections. The link count remains visible in the inspection view during replay. The rendered panel uses the simulated node positions directly.

The [hood](../examples/hood.ts) is one application of the SDK's `latticePanel` and `lattice` functions. A 13 × 15 grid carries axial, diagonal and second-neighbor links. The perimeter follows the collision deformation over 90 ms. The internal nodes move under the [Rust solver](../portable/rigid/src/lattice.rs) at 120 Hz. Axial link constraints use XPBD compliance, plastic flow beyond yield and irreversible tensile failure on selected links. A link can fail without deleting graphics triangles.

For arbitrary structures pass nodes and links to `lattice`. Use metres, kilograms, seconds, stiffness in N/m, and dimensionless engineering strain. A zero mass marks a prescribed node. Call `pin` to set its next target and `step(dt)` to integrate. Read `snapshot()` for positions, velocities, current rest lengths, strains and failed links. The reported strain is measured before plastic flow and freezes at failure. The [tests](../tests/lattice.test.ts) check mass-weighted projection, yield, fracture, predicted collapse and native/WASM agreement.

This prototype couples the rigid body to the hood in one direction. Panel loads do not feed back into vehicle motion. It has no panel self-contact or collision detection between links and the environment. The coefficients are illustrative.
