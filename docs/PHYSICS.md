# Fixed-step physics

[The marble example](../examples/physics.json) drops a brass sphere onto a tray with horizontal velocity. Over one second it rolls toward the raised stop, hits it and travels back.

After evaluating a scene with physics, call `validatePhysics(frame)` to check references against the generated model. Scenes without physics pass validation. Simulation requires a nonempty body map.

```ts
const result = await simulate(frame, 120, 4)
const preview = structuredClone(frame.model)
for (const [name, matrix] of Object.entries(result.frames.at(-1)!.transforms)) {
  preview.objects[name].matrix = matrix.slice()
}
```

## Scene fields

`physics` accepts three keys. All objects use strict schemas.

- `gravity` defaults to `[0, 0, -9810]` in mm/s². Studio uses world Z up.
- `dt` is the fixed timestep in seconds, from 1/1000 through 1/30. The default is 1/120.
- `bodies` maps exact model object names to body descriptions. Only listed objects participate in collisions and appear in samples.

Each body requires `type` (`fixed` or `dynamic`) and `shape` (`box`, `sphere` or `cylinder`). Optional contact properties are nonnegative `friction` (default 0.5) and `restitution` from 0 to 1 (default 0). Dynamic bodies also accept positive `mass` in kg (default 1), world XYZ `velocity` in mm/s and `angularVelocity` in radians/s (both default to zero), and `ccd` for continuous collision detection (default true).

Colliders use the center and scaled dimensions of the mesh's local bounding box. Boxes follow object rotation. Spheres use half the largest dimension as radius. Cylinders use half the larger XY dimension as radius and extend along local Z. These are solid approximations. A torus represented by a box will have no collision hole.

## Sampling and replay

`simulate(frame, steps, stride)` returns `{ backend, dt, frames }`. Use a nonnegative integer step count and positive integer stride. Each sample contains `step` and `transforms`, a map of column-major world matrices with translation in millimetres at indices 12–14. Step zero copies the original matrices exactly. The final step is always included once, even for zero steps or a partial stride. Sampling leaves the solver timestep unchanged.

Each call creates a fresh world and leaves the input untouched. For deterministic replay with the same engine build and runtime, restore step zero and use the same scene settings. Body creation follows sorted object names. Later samples can restore visual poses only. They omit velocities and solver state.

## Replacing the engine

`src/physics.ts` owns validation, collider fitting, sampling and cleanup. Implement its `PhysicsBackend` interface and change the lazy adapter import in `simulate`. The adapter owns initialization, stepping, pose extraction with original scale, and native resource release. The current adapter loads the installed Rapier compatibility package only when simulation runs.
