# Attaching vehicle art

Use [attachVehicleArt](../src/vehicle-art.ts) from a scene builder. It parses both inputs and returns a separate scene. [Solara](../examples/solara.ts) is a working example.

## Agent workflow

1. Inspect the course's dynamic chassis and its vehicle wheel array. Record the order, steering and drive flags. Keep the collider dimensions and tuning in the course or scene builder.
2. Author a Z-up assembly with the chassis pivot at XY zero. Center each tire on its axle, with equal local X and Y diameters and local Z along the axle. Use a common diameter and axle height. Choose a yaw that points the nose toward +Y and aligns axles with X.
3. Save the IDs returned by the art builder. List one tire root per physics wheel in array order. Include every rotating detail once in its members, even if already parented. Leave fenders and fixed trim outside the groups. Exclude staging parts by ID.
4. Set scale to desired wheelbase divided by authored wheelbase. Inspect the returned scene with the suspension unloaded and after settling. Replay steering and braking to check hub alignment, tire clearance and course behavior.

```ts
import { attachVehicleArt } from '../src/vehicle-art.js'

const scene = attachVehicleArt(course, art, {
  chassis: 'kart',
  wheels: [
    { root: 'rearLeft', members: ['rearLeftHub', 'rearLeftRim'] },
    { root: 'frontLeft', members: ['frontLeftHub'] },
    { root: 'rearRight', members: ['rearRightHub'] },
    { root: 'frontRight', members: ['frontRightHub'] },
  ],
  exclude: ['studioFloor'],
  prefix: 'coupe_',
  scale: 6 / 13,
  yawDeg: -90,
  restLength: 2.55,
  groundZ: 0,
  replaceChildren: true,
  hideChassis: true,
  bodyLift: { sagMargin: 0.14 },
})
```

## Placement and ownership

The helper samples assembly poses at time zero, converts members to tire-local space and attaches the remaining parts to the chassis. The scaled tire diameter sets twice the rolling radius. Rotated and scaled tire centers supply mount XY. Mount Z is zero and the unloaded axle sits one rest length below it. Omitting groundZ preserves chassis height. Supplying it places the unloaded tires on that plane.

By default existing children remain. Enable replaceChildren only for a chassis whose entire decorative subtree can be discarded. The helper rejects collisions even with parts selected for removal. Sandbox hideChassis adds the chassis to invisibleMeshes once, preserving other hidden meshes, children and physics.

The default prefix is empty. A prefix namespaces parts, procedural shapes, mesh assets and materials. Override materialPrefix separately to keep stable part IDs. All imported resource names must be available, including materials used only by excluded parts. Keep IDs within 64 characters, beginning with a letter and continuing with letters, digits, underscores or hyphens.

## Suspension clearance

bodyLift defaults to zero. Supply a fixed lift in scene millimetres or use sagMargin for equal static loading on level ground. The estimated lift in millimetres is

```text
mass * abs(gravityZ) / (wheelCount * stiffness) + sagMargin
```

Solara uses 1 kg, 1000 mm/s² and four 250 N/m springs. The shell rises 1.14 mm including the 0.14 mm margin. Wheels, mounts, collider and suspension settings stay fixed. Check full travel separately because impacts can compress the springs further.

Run the focused checks from studio with `AGENTIC3D_HOME=$(mktemp -d) node --import tsx --test tests/vehicle-art.test.ts tests/vehicle.test.ts`.
