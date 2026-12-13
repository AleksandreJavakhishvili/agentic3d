# Architecture and decisions

## Data flow

```text
External agent → MCP stdio or CLI → commands → validated scene → SQLite
                                                    ↓
                                              evaluated Frame
                                              ↙      ↓      ↘
                                     WebGL viewer  Cycles   GLB
```

The browser reads the live scene through a loopback GET server. It has no scene write endpoints. External agents select goals and make changes. There is no embedded model or background agent. The viewer can remain closed.

## Decisions for 0.1

1. **Use TypeScript and one command registry.** CLI, MCP and scripts run the same Zod schemas and handlers in src/commands.ts. Node 24 supplies SQLite. TypeScript allows reuse of the scene definitions and geometry library between Node and the browser. Introduce a native backend when profiling or a required algorithm justifies it.
2. **Own the document.** The portable input is version 1 JSON. The schema lives in src/schema.ts. Each name maps to a material, light or primitive. Scene values are data with no embedded executable code. Coordinates are right-handed, Z up in millimetres. Colors use sRGB hex, camera span is vertical in millimetres, and exposure is in stops. Square panels face the origin. Preview brightness and floor shading are renderer-specific.
3. **Separate procedural authoring and evaluated geometry.** src/scene.ts selects a generator and adds primitives. src/ring.ts contains the jewelry-specific geometry. Reusable vertex arrays, triangle indices and optional normals live in a mesh table. Instances reference a mesh and material and carry a column-major 4×4 world matrix. These plain data structures form the Frame handoff to renderers. No Blender objects are serialized into the source document.
4. **Keep history append-only.** One local directory holds one project. The store initializes the ring once. A SQLite conditional insert compares the caller's base against the latest revision in one statement. Stale writes return a conflict. Restore appends a copy. Scene revisions are independent from the format version. Label and UTC time are stored in history. Local revision IDs do not identify revisions in other projects.
5. **Publish finished renders atomically.** Each job snapshots a revision, applies temporary changes and runs a separate Python process with the evaluated Frame. The renderer has a ten-minute process timeout. Only after decoding the PNG does the caller rename the completed metadata to shot.json. The gallery lists completed renders by source revision. The agent can inspect whole-frame channel clipping and mean luma or retrieve the exact scene used for each variation. The diagnostics describe image exposure only.
6. **Portability has explicit boundaries.** The source JSON requires matching generator code. GLB preserves the evaluated asset, converts millimetres and Z up to metres and Y up, and uses transmission and index-of-refraction extensions. The Blender export includes the studio camera, lights, materials and floor. GLB omits the studio environment. Differences between rendering implementations are expected.

## Adding capabilities

- Add a command once in src/commands.ts. Keep storage and side effects outside the geometry generator. Add invalid-input, concurrency or round-trip coverage as appropriate.
- For a generator, add a bounded parameter schema, register it in the scene evaluator and generator enum, and supply geometry tests and an example. Existing documents will need migrations if a future generator changes existing semantics.
- For a new renderer, consume Frame. Compare geometry bounds, camera projection and light calibration using the same examples before adding renderer-specific controls.
- For simulation, define the minimal contract with a working fixed-step demo and an adapter. Preserve stable instance identities, time units and cached transforms independently of the chosen solver. Keep game packaging outside the authoring path.
