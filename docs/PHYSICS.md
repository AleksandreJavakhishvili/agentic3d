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

`physics` accepts four keys. All objects use strict schemas.

- `backend` defaults to `rapier`. Choose `native` for the Agentic3D sphere solver.
- `gravity` defaults to `[0, 0, -9810]` in mm/s². Studio uses world Z up.
- `dt` is the fixed timestep in seconds, from 1/1000 through 1/30. The default is 1/120.
- `bodies` maps exact model object names to body descriptions. Only listed objects participate in collisions and appear in samples.

Each body requires `type` (`fixed`, `kinematic` or `dynamic`) and `shape` (`box`, `sphere` or `cylinder`). Optional contact properties are nonnegative `friction` (default 0.5) and `restitution` from 0 to 1 (default 0). Dynamic bodies also accept positive `mass` in kg (default 1), world XYZ `velocity` in mm/s and `angularVelocity` in radians/s (both default to zero), and `ccd` for continuous collision detection (default true).

Colliders use the center and scaled dimensions of the mesh's local bounding box. Boxes follow object rotation. Spheres use half the largest dimension as radius. Cylinders use half the larger XY dimension as radius and extend along local Z. These are solid approximations. A torus represented by a box will have no collision hole.

## Compare solvers

The [Switchback scene](../examples/marble-run.json) uses the native solver. Run these commands in a temporary project from the studio directory.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/marble-run.json
  npm run -s x simulate '{"steps":120,"stride":10}'
  npm run -s x simulate '{"backend":"rapier","steps":120,"stride":10}'
)
npm run -s physics:bench
```

The override applies to one call. Movies use the scene's physics setting. The movie backend option selects the renderer. See [measurements](PHYSICS-BENCHMARK.md).

Native supports dynamic spheres against each other and fixed or kinematic spheres, oriented boxes and oriented cylinders. A cylinder has a curved side and two flat caps. At the rim, the contact normal points from the nearest point on the circular edge toward the sphere center. If the center starts inside, the solver pushes the sphere out through the closest side or cap.

The native solver integrates uniform gravity, resolves contacts with normal and friction impulses including spin, and makes up to six passes per subdivision. With CCD enabled, predicted travel controls subdivision at 35% of radius. Above 512 subdivisions the step fails explicitly. This discrete approximation can miss grazing impacts. The solver scans body pairs directly and targets small scenes. Native rejects dynamic boxes and dynamic cylinders. Use Rapier for those shapes or for larger worlds.

## Sampling and replay

`simulate(frame, steps, stride)` returns `{ backend, dt, frames }`. Use a nonnegative integer step count and positive integer stride. Each sample contains `step` and `transforms`, a map of column-major world matrices with translation in millimetres at indices 12–14. Step zero copies the original matrices exactly. The final step is always included once, even for zero steps or a partial stride. Sampling leaves the solver timestep unchanged.

Each sample includes sorted `contacts` pairs of object names. Step zero has an empty list. Native reports contacts encountered within the sampled step, including brief rebounds. Rapier checks current shape proximity within 0.02 mm and positive contact impulses, which also capture brief impacts. Use stride one to capture successive steps. A larger stride omits contacts in skipped steps.

Each call creates a fresh world and leaves the input untouched. For deterministic replay with the same engine build and runtime, restore step zero and use the same scene settings. Body creation follows sorted object names. Later samples can restore visual poses only. They omit velocities and solver state.

## Live worlds

Use `await openPhysics(frame)` from the SDK for direct control. It returns a solver with `dt`, `backend`, `step()`, `contacts()`, `transforms()` and `free()`. Apply a center-of-mass impulse with `impulse(name, [x, y, z])` in kg mm/s. Reset a dynamic body to authored motion with `reset(name)`. Toggle collisions and motion with `enable(name, boolean)`. Free the world in a finally block. Use [createSession](SANDBOX.md) for game rules on top of this API.

## Replacing the engine

`src/physics.ts` owns validation, collider fitting, sampling and cleanup. Implement its `PhysicsBackend` interface and change the lazy adapter import in `loadBackend`. The adapter owns initialization, stepping, pose extraction with original scale, and native resource release. Each simulation loads the chosen adapter on demand. Register new names in physicsEngineSchema, shared with the agent command.

## Moving platforms

Set a body's type to `kinematic` and animate the part's position or rotation. The platform follows the first key at time zero. Each solver samples the same animation at the end of every fixed tick. A moving surface transfers momentum to dynamic bodies, including through rotation. An impulse cannot change its path.

Use a sphere, box or cylinder. A track on an ancestor also works when the ancestor has no physics body. Visual children ride along. Kinematic bodies require at least one transform track and cannot descend from another physics body. For an off-center mesh the rotation pivots about the object origin.

Keep per-tick turns below 180 degrees. Use matching endpoints for loops. Discontinuous keys and loop seams can produce high surface velocities because the collider moves through the gap in one tick. Native CCD accounts for obstacle translation and angular sweep in its subdivision estimate. Contacts and trajectories can differ across backends.

### Tidal Crossing

Steer the pearl past two sliding gates to reach the sun. The [scene](../examples/crossing.json) uses only the sandbox rules and the same motion data as the reviewer. Copy these commands into a POSIX shell to test both routes without modifying the active project.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/crossing.json
npm run -s x play '{"inputs":[{"ticks":540,"x":1,"y":0}]}'
npm run -s x play '{"inputs":[{"ticks":120,"x":0,"y":0},{"ticks":540,"x":1,"y":0}]}'
npm run -s x package_game
```

The first route runs into a gate. The second waits one second before moving right and wins. Open the returned HTML locally to play with arrow keys, WASD or the touch stick.
