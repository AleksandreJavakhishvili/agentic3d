# Exploratium implementation plan

## 01 · Agent-operated product studio

One local scene, one validated command surface, multiple clients. Acceptance requires an agent to inspect the scene, change a stone and lighting in a single revision, render, evaluate the image, and restore a previous revision. A second client must detect stale edits. A person can review the same scene without installing a model or connecting an account.

- Define a versioned scene and evaluated triangle geometry. Use two generators to exercise the boundary.
- Expose identical operations over CLI and MCP stdio. Persist complete revisions transactionally.
- Implement the three-sided half eternity band as a procedural example. Compare to the reference visually.
- Review geometry in a small orbit viewer. Render offline in Cycles, including a portable Blender export.
- Test validation, concurrency, geometry, transport, rendering and browser behavior. Record exact results in STATUS.md.

## 02 · Authoring beyond the demo

Add reusable meshes, hierarchies, transforms, asset hashes and glTF interchange driven by a second product scene. Version generator implementations before external distribution. Add an image comparison harness with fixed cameras and lighting. Keep target selection and aesthetic evaluation in external agents.

## 03 · Simulation and playback

Introduce a fixed-step runtime only when a demo needs motion. Start with a rigid-body adapter. Check gravity, contact, sleep, replay and state capture on identical fixtures. Keep solver-native state separate from portable transforms. Compare a custom solver using the same tests. Record backend versions and baked output.

## 04 · Game creation

Ship a standalone runtime consuming optimized scene assets without the studio. Add input, scripting, play mode, packaging and headless tests, beginning with one interactive demo. Expand based on measured bottlenecks. Avoid building speculative plugin APIs before multiple implementations exist.
