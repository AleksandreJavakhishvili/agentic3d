# Studio 0.1 verification · 2026-12-14

The first product-visualization milestone works locally. The default workspace remains at revision 1 with six color renders. The active project and generated artifacts live under .local and are excluded from source control.

## Implemented

- Ten shared tools across CLI and MCP. Inspect scenes, filter world bounds, discover parameters, edit, replace, review history, restore, render, list renders and export.
- Three procedural entry points. The ring has 15 face stones and two rows of 16 stones at default dimensions, 180 instances and 184,450 triangles across instances. The assembly example uses cylinders, a cone and a sphere. The torus example uses a separate parameter schema.
- Blender Cycles produces the catalog images. A first lighting trial lost the rear outline against the floor. Adjusting the reflection tent and darkening the floor seen in glossy rays improved separation. The result is art-directed studio lighting.
- The fixed-camera series contains colorless, ice blue, blush, canary, mint and champagne stones. The 1600 × 1200 colorless image has about 0.41% of pixels with a channel at or above 254. The series can be recreated with npm run study.

## Checks run on Apple silicon

| Check | Result |
| --- | --- |
| Node 24.22.1, strict TypeScript and Vite build | Passed. Lazy WebGL chunk about 810 kB minified, 244 kB compressed, above Vite's size advisory. |
| TEST_CYCLES=1 npm test | 11 passed. Geometry, validation, stale writes, history, assembly, GLB round trip, MCP stdio, image response and temporary changes. |
| External npm MCP launch from /tmp | Discovered ten tools and read six render records. |
| npm run review | Passed desktop and narrow mobile Chrome layouts, render selection, scene inspection, orbit and reset. |
| Live change in an isolated project | A separate process opened the lamp example. Viewer detected revision 2 and displayed the newly completed Cycles render. |
| Blender 4.5.3 Python module | Reopened master, verified Cycles, 47 stone objects, millimetre scale and 72 samples. |
| Delivery archive | Checked archive integrity. Contains six images, Blender master, GLB, source scene and README. |

## Limits and follow-up

This is a local POC. The browser uses WebGL 2 and a fast preview shader. It cannot predict exact Cycles output. Cycles glass uses RGB tint and a single IOR. There is no measured gemstone dispersion or spectral grading. The ring is a photo-based model. Check intersections, wall thicknesses, seats and dimensions separately before any fabrication.

The editor supports generated geometry and simple assemblies. There is no general mesh editor, solver, timeline, game runtime, network collaboration service, or automatic aesthetic optimizer. MCP is available as a process and has not been registered in any global client configuration.

Next, test a more complex non-jewelry scene with imported meshes and hierarchical transforms, add versioned asset references and a fixed-camera regression suite, then benchmark a standalone simulation adapter. See [the plan](PLAN.md).
