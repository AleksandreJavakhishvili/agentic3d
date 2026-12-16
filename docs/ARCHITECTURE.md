# Architecture and decisions

## Data flow

```text
External agent → MCP / CLI / SDK → shared commands → versioned scene → SQLite
                                                        ↓
                                                evaluated Frame
                                     ┌──────────┬───────┼────────┬─────────┐
                                   WebGL     Metal/CPU  CAD   simulation  games
                                     ↓          ↓        ↓        ↓         ↓
                                 desktop     PNG/MP4   STEP   transforms   HTML
                                 browser                STL
```

The review clients access a read-only loopback server. Agents decide which edits to make through the command layer. Rendering, exporting and simulation run without an open viewer or hosted model.

## Where machine learning can help

An external agent can already propose poses, scene changes, camera angles and lighting through the same commands. For example, it can preview a motion adjustment, check the delivered GLB against the original poses, inspect the [support sweep](CHARACTERS.md#check-a-range-of-observation-rates), and revise its proposal before committing. Saved projects and packaged games remain usable without the proposing model.

A candidate for a future learned component is ranking export settings before an expensive search. A model could predict which bake rate and timing are likely to satisfy the requested constraints. Keep the original constraints and run the same checks on every selected delivery. Fall back to the ordinary search when the proposal fails. This is a design option. No ranking model is trained or bundled.

Evaluate any proposed ranker against a simple deterministic ordering on scenes excluded from training, keeping related revisions in the same split. Track time to first verified delivery, failed tasks, solution quality, inference cost and agent tokens. A faster search can still miss a smaller passing export. Preserve exhaustive selection when users ask for the smallest file. A passed sampled check only establishes the tested properties under the supplied model.

## Decisions

1. **Keep a single API.** TypeScript types for the SDK and machine-readable input descriptions for CLI and MCP derive from the Zod command registry. New operations go in src/commands.ts. The scene schema is independent of all three transports.
2. **Own the scene.** Version 1 JSON uses millimetres and Z up. Materials and light colors are sRGB hex. Camera span is vertical. Exposure is in stops. Named rectangular panels have position, target, roll and power. Scene documents contain declarative data. No arbitrary scripts execute when a scene loads.
3. **Keep geometry portable.** The evaluator creates a mesh table of positions, indices and optional normals plus instances with named materials and column-major world matrices. Parent rotation and translation propagate to children. Parent dimensions affect only the parent mesh. Cycles in the hierarchy and missing references fail before committing. Procedural geometry, imported OBJ and ring meshes share this representation. The JSON retains construction intent. GLB bakes the evaluated geometry, converts to metres and Y up, and carries a [portable shot](SHOT.md) by default. Mesh variants share attribute buffers across finishes. Indices use 16 bits when all possible vertex indices fit below the reserved restart value, otherwise 32 bits. The export manifest records engine version, source revision and SHA-256 hashes for both files and all evaluated meshes.
4. **Keep history append-only.** A workspace is one directory with SQLite revisions, render records and exports. A conditional insert compares the supplied base against the latest revision atomically. Stale writes fail. Restoring appends a copy. Project revisions and file format versions are separate. Tests set an isolated directory before loading application modules.
5. **Render locally.** src/tracer.ts flattens one Frame into shared, aligned world-space buffers. The C++ renderer uses CPU threads and a BVH. The Swift host dispatches native Metal kernels against hardware ray intersections. Both return linear sample sums for a shared tone mapping and PNG encoding step. Auto mode reports why it fell back to CPU. The WebGL preview is approximate. Three-band dispersion approximates gem color separation. This is not a full spectral solver.
6. **Publish completed renders.** Each job snapshots a revision and may apply temporary changes. The gallery receives metadata via atomic rename after PNG decoding. A foreground mask, computed by projecting mesh triangles, guides optional lighting trials. Agents can compare actual images, scores and patches before committing.
7. **Isolate runtime state.** Animation sampling copies the authored document. Physics operates on evaluated world transforms through a fixed-step adapter. Video export streams PNGs to ffmpeg. Games use a shared deterministic simulation for the command-line agent and browser runtime. Packaged HTML contains compiled game code, evaluated assets and rules. It does not need an editor or project database.
8. **Preserve honest interchange.** OpenCascade creates analytic CAD solids for eligible primitives. Mesh geometry exports as faceted surfaces. STEP and STL outputs require validation for fabrication. The general modeling and render paths have no CAD installation dependency.

## Extending the platform

Validate new generator parameters before allocation, test topology and keep fixture scenes with the implementation. Add explicit migrations before breaking existing generator semantics. For new rendering or simulation backends, reuse the input fixtures and compare units, geometry, replay, image convergence and timing separately.

## Portable motion simulation

[Drone Park](DRONES.md) uses a separate fixed-step SI simulation alongside studio rigid bodies. The shared Rust dynamics and components have no browser, scene database or controller dependency. A vehicle adapter maps controls to motor loads. Native and WASM entry points share one batch runner, while the browser advances the same vehicle one tick at a time. Settings and inputs can be versioned in the scene. Visualization and sensor noise do not feed back into the vehicle controls.
