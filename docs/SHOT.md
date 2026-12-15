# Portable shots

Use **Scene → GLB** in the desktop or browser reviewer. Selecting a render exports its saved model, materials, camera, lights and aspect ratio, including temporary edits. Live preview uses the authored camera at 4:3. Orbiting changes only the viewport. The JSON button keeps the source construction parameters.

## Focus and depth of field

The CPU and Metal tracers sample a circular aperture for each camera ray. The camera stays orthographic. Set `camera.aperture` to the aperture diameter in mm. Zero or omission keeps the entire shot sharp. `camera.focusDistance` is the axial distance in mm from the eye to the sharp plane. Set it to null or omit it to follow the target. Both numbers support [animation tracks](ANIMATION.md). Increase samples for shallow focus.

Use `focus_camera` in the CLI, MCP or SDK with object IDs from `inspect`. For example, load `examples/mesh.json` in a disposable workspace and run the following command.

```sh
npm run -s x focus_camera '{"subjects":["front"],"aperture":2,"height":800}'
```

The command returns a camera patch for a temporary render or a revisioned edit. It measures the near and far depths of the selected geometry along the viewing axis and focuses halfway between them. It includes hidden surfaces. Choose feature IDs such as eyes or gems for more precise placement. For moving scenes, supply the desired pose or time and sample the same time in the render. An active lens track overrides a static camera edit.

The predicted geometric blur diameter in pixels at axial depth D is `aperture × |D − focusDistance| / focusDistance × height / span`. The reported `maxBlurPixels` is the maximum across the selection at the requested image height. Halve the aperture to halve this estimate. The estimate excludes noise, pixel filtering and denoising. Focus does not change the geometric visibility masks.

GLB shot metadata retains lens settings. Standard GLB cameras and the WebGL preview display the all-sharp projection. Fitting a shot scales focus offset relative to the subject and preserves the aperture cone angle.

## Panel shadows in WebGL

For a moving object over a tabletop, enable `previewShadow` on the key light first. An empty object selects the defaults. The setting works in Live 3D and packaged sandbox games with `game.lighting` set to `"studio"`. [Orbit Arcade](../examples/orbit-arcade.json) uses a 1024-pixel key map and a 512-pixel animated rim map.

A sample `edit` payload for a project at revision 2 with a light named `key` follows. Supply the current base revision when applying it.

```json
{
  "base": 2,
  "label": "Preview key shadows",
  "changes": {
    "lights": {
      "key": { "previewShadow": { "resolution": 1024, "radius": 2, "strength": 0.8 } }
    }
  }
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `resolution` | 1024 | Square map edge in pixels. Choose 512, 1024 or 2048. Doubling it quadruples pixel storage. |
| `radius` | 2 | Filter radius in texels, from 0 to 8. Larger values soften the edge and can add grain. |
| `strength` | 0.8 | Fraction of this panel’s direct light removed under full occlusion, from 0 to 1. |

The options object is replaced as a unit. Set `previewShadow` to `null` to disable it. Up to four panels can cast shadows. Each enabled panel adds a depth pass when geometry or lighting moves. The studio reuses depth maps during camera-only orbit and zoom.

The map projects from the panel center toward its target through a 120° field of view. Depth coverage runs from 0.025 to 20 times the center-to-target distance. Outside that region the panel remains unshadowed. The filter approximates softness with a fixed radius. It cannot reproduce a distance-dependent penumbra, transparent shadow tint or caustics. The studio's custom faceted glass shader is excluded. Sandbox meshes use opaque preview materials. Each depth map attenuates only its own panel. Other lights and environment reflections remain independent.

GLB shot metadata preserves the settings for Agentic3D. Native rendering handles area-light visibility separately. Changing preview settings alone produced identical Metal PNG bytes for Orbit Arcade at 480 × 320 and 12 samples. Run `TEST_CHROME=1 node --import tsx --test tests/panel-shadows.test.ts` to check an offline two-color scene where only the blue light moves and casts a shadow.

## Agent workflow

Run from `studio/`. These commands read the project without editing its history.

```sh
npm run -s x export
npm run -s x export '{"aspect":1}'
npm run -s x export '{"shot":false}'
npm run -s x renders
npm run -s x import_shot '{"aspect":0.75,"fill":0.82}'
```

Pass a returned render ID as `renderId` alongside its `revision` to export that snapshot. An explicit aspect overrides the snapshot's aspect. The manifest records the source, export settings and hashes. For a standalone asset without a project edit, use `compile_glb` with a JSON string in `source`. It writes a new file per request under the workspace exports directory. Use a persistent MCP connection for repeated jobs.

The SDK can read shot metadata directly or preview a transfer to the current model.

```ts
import { readFileSync } from 'node:fs'
import { openStudio, readShot } from './src/sdk.js'

const bytes = readFileSync('release/Showcase/Allegra/model.glb')
const studio = openStudio()
try {
  const original = readShot(bytes)
  const proposal = { glb: bytes.toString('base64'), aspect: 0.75, fill: 0.82 }
  const { shot, source } = await studio.call('import_shot', proposal)
  console.log(original, shot, source)
  // To save, pass the same proposal with commit set to
  // { base: source, label: 'Portrait' } after reviewing the proposed shot.
} finally {
  studio.close()
}
```

`import_shot` accepts up to 32 million base64 characters. Use stdin with the CLI for large arguments. Omitting the file uses the current rig. The optional commit replaces camera, lights, exposure and environment together and checks the base revision. Choose render dimensions that match the returned aspect. The native project stores aspect through render dimensions.

With `fill`, the engine projects model vertices into camera space and frames the limiting dimension. It scales panel dimensions and offsets with the camera span and scales power by the squared ratio to preserve radiance. A transfer outside the studio's size, coordinate or power limits fails validation. Without fill, a direct transfer assumes compatible model scale and placement.

## Interchange limits

The [glTF camera](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#cameras) is orthographic. Studio coordinates are converted from Z-up millimetres to Y-up metres. Each rectangular emitter gets a wide spotlight proxy through [KHR_lights_punctual](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_lights_punctual). A proxy lacks the panel's shape, reflections and soft shadows. Intensity is an approximation in scene-relative units. Other viewers may apply their own cameras, environments and tone curves.

The default scene stores the exact studio shot as `extras.agentic3dShot` version 1. Reimport reads that snapshot only. Third-party tools can strip metadata or edit the standard nodes independently. The command does not reconstruct arbitrary GLB geometry, animation, or edits to those nodes. Keep scene.json to continue editing the full model.

## Animated GLB

By default GLB contains a still. To export a playable clip in a scratch workspace, run the following in a POSIX shell.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/animation.json
npm run -s x export '{"motion":{"fps":30}}'
npm run -s open -- examples/physics.json
npm run -s x export '{"shot":false,"motion":{"fps":60,"duration":1.5}}'
```

The same motion object works with MCP export, compile_glb and the SDK function `glb(evaluate(scene), { motion: {} })`. An empty object uses 30 fps and the authored clip length or one second for physics alone. Choose 1–120 integer fps and 0.001–60 seconds. Long authored clips require an explicit shorter duration. The encoder limits work to one million node samples and rejects sheared transforms and clips with no sampled changes.

Each bake includes time zero and the exact end time, rounded to float32 for GLB. Simulated bodies and their attached parts use the movie sampler. A looping track wraps at its endpoint. Players choose whether to repeat the clip. LINEAR interpolation approximates movement between samples. Set `"interpolation":"STEP"` for held poses across the entire clip. Use enough samples to capture fast rotations and short events.

[Cloth](PHYSICS.md#cloth-and-rigid-contact) and [contact fibers](MODELING.md#compressing-fibers-against-a-moving-box) export position deltas as GLB morph targets. Identical shapes share a target. The encoder accepts up to 128 distinct non-base targets per mesh and two million morph vertices in total. Reduce the duration, vertex count or sample rate for large meshes.

With shot enabled, the camera and spotlight proxies can move. Zoom, exposure and light power stay at their initial values. The export manifest, compile_glb result and animation extras list these source tracks under `staticTracks`. The editable scene.json retains all original curves and simulation parameters.

### Bake a recorded game or simulation

Add `motion` to an `export` request containing a [game replay](SANDBOX.md#debug-a-replay) or [simulation capture](PHYSICS.md#export-a-captured-simulation). Without `motion` the capture exports a single pose. For inline scenes, pass the same recording and motion settings to `compile_glb` or the SDK function `glb`. For example, this exports Moon Orchard with its recorded player path and pickups.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/orchard.json >/dev/null
  node -p 'JSON.stringify({motion:{fps:24},replay:require("./examples/replays/orchard.json")})' | npm run -s x export -
)
```

The default duration runs from spawn through the requested tick, or through all recorded inputs when the replay omits the tick. An explicit duration trims the clip or holds its final pose. Tick zero alone has no motion. Use a still for that case. For native fractional impacts, the last pose shows the contact estimate at the capture tick on the animation clock. Use the physics report for precise contact time.

Game visibility changes use separate parent nodes with stepped zero or unit scale at the simulation tick. Even a brief disappearance between two transform samples is preserved. Transforms, camera tracking and mesh deformation remain sampled at the requested fps. The file contains baked animation. Use `package_game` for interactive play.

The project export keeps the patched live scene in `scene.json` and records the replay inputs or simulation overrides in `manifest.json`. These files can reproduce the bake without the original revision history. Review the manifest before sharing it if player inputs are private.

## Reviewing motion

Open **Live 3D** on a revision with animation or physics. Play or drag the slider to request sampled poses once. Pause holds the current frame. Orbit or Fit all takes manual control of the camera. Reset view resumes camera tracking. Stop returns to the authored pose. The Lighting panel follows the sampled light positions, power and exposure. Its command uses the sampled time and authored camera, even after manual orbit. A saved PNG or revision change ends playback.

The timeline previews up to 60 seconds at 30 samples per second, or three seconds for physics alone. It caps preview data at 100,000 node samples and one million deforming vertex samples. The static contact shadow is hidden during motion. The timeline GLB button exports transforms and morphs over this interval with the GLB limitations above. The Scene drawer still exports the source project and static GLB.

For an editable still at a given time, run these commands on a motion revision.

```sh
npm run -s x sample '{"time":0.2,"freeze":true}'
npm run -s x render '{"time":0.2,"freeze":true,"width":800,"height":600}'
```

Both share the SDK function `freezeMotion(scene, time)`. The returned scene removes animation, game rules and physics. Simulated assemblies expand prefab instances and flatten parents into world poses. The poses must fit the scene's coordinate limits. The source revision is unchanged. Omit freeze for the original keyframe-only sampling behavior.

## Product-only GLB

Use `product` on `export`, `compile_glb` or SDK `glb(frame, options)`. Example CLI call for a scene with a floor object named plinth

```sh
npm run -s x export '{"product":{"exclude":["plinth"],"heightMm":200}}'
```

Specify either `include` or `exclude` using evaluated object IDs. Selection is exact and does not expand descendants. An empty options object selects all objects. The optional height uses indexed world geometry in the evaluated pose, along world Z. The GLB root converts to meters and Y up, multiplying all dimensions and offsets about the world origin by the same factor. Ground at world Z zero first if the asset should sit at zero. Flat selections cannot be resized to a positive height. Omitting height preserves physical dimensions.

The product GLB contains the selected meshes and their materials. Cameras, lights and shot metadata are omitted. Explicit `shot:true` and motion baking conflict with this option. The editable JSON and source mesh hashes still describe the complete source. The manifest records the selection, original height, scale and selected instance and distinct geometry counts. Standard GLB materials approximate the rendered surfaces.

### Product turntable

Set `product.turntableSeconds` to a duration from 0.1 to 3600 seconds for a single constant-speed revolution. The optional clip rotates all selected meshes together around a vertical axis through the original selection's horizontal bounds center. It preserves initial placement, scale and height. The standalone viewer loops this clip with play and pause controls. Reduced-motion users start paused. Other players choose their own loop settings.

```sh
npm run -s x export '{"product":{"exclude":["plinth"],"heightMm":200,"turntableSeconds":4,"review":true}}'
```

### Standalone review

Set `product.review` to true in `export`, `compile_glb` or Compose `save` to write `review.html` beside the GLB. The response includes the review path. The HTML contains the exported bytes and viewer code. It works from disk with WebGL 2 and needs no server. Drag to orbit, scroll to zoom, adjust studio rotation, switch to wireframe or save a byte-identical copy of the GLB. Preview lighting uses the shared studio panorama. The displayed dimensions are the glTF viewer's world bounds in millimetres, in X, Y, Z order with Y up. This preview does not simulate production ray tracing or reproduce the original light rig.

For in-memory SDK use, `await productReview(await glb(frame, {product: {exclude: ['plinth']}}))` returns the HTML string. Use self-contained product GLBs with optional turntable motion. The binary-only `glb` function writes no files.

The exporter shares byte-identical geometry accessors across meshes, even when only triangle indices match. It compares the final encoded bytes after hashing and keeps index widths and attribute roles separate. This reduces transfer size without changing triangle count or material assignment. See [the headphone measurements](../benchmarks/headphones/README.md#lossless-geometry-packing).

### Bounded detail reduction

For a lighter static product, add `maxDeviationMm` inside `product`. The limit is in delivered millimetres after applying `heightMm`. Omit it to retain all triangles. The editable source, physics, ray-traced image and CAD geometry stay at their original resolution.

```sh
npm run -s x export '{"product":{"exclude":["plinth"],"heightMm":200,"maxDeviationMm":0.1,"review":true}}'
```

Inspect `product.detail` in the export manifest, Compose result or `compile_glb` response. The source and output triangle counts include all selected instances. The report also gives the number of distinct reduced meshes and largest measured deviation. Check the standalone review before delivery. The geometric bound does not guarantee matching highlights, thin clearances, nonintersection or unchanged contact between parts.

The Rust kernel recognizes consistently triangulated rectangular grids wrapping along both axes, including closed tubular sweeps with smooth normals. It tests integer strides of 8, 4 and 2, keeping at least eight samples per axis, both seam connections and the retained vertices' normals. Each stride must divide both dimensions. It rejects degenerate faces and local orientation reversals. Meshes touching either end of the selection's vertical extent and unsupported topologies keep their original geometry. All selected instances sharing a mesh must pass the same reduction.

For open sweeps and material slices, the kernel recognizes ordered triangle strips even when the vertex array has been renumbered. It keeps the full circumference and both boundary rings. At a cap fan it retains enough latitude rings for a rounded cap, including the equator. This conservative rule applies to flat caps too. Short spans can therefore stay unchanged. A nested subdivision of the remaining length tests which intermediate rings can be removed without exceeding the requested displacement or reversing face orientation.

The reference is the original GLB's float32 positions, with the output transforms applied. On closed grids, equal strides align coarse triangle diagonals with the fine grid. Over each fine triangle the difference of corresponding positions is affine. Its norm is bounded by the maximum at that triangle's vertices by convexity. Checking every vertex therefore bounds the entire corresponding surface in both directions, subject to numerical roundoff. See [measurement and limitations](../benchmarks/headphones/README.md#bounded-detail).


An open tube strip spans one circumferential interval and multiple longitudinal intervals. In strip coordinates the new diagonal crosses intermediate rings, adding comparison points beyond the original vertices. It intersects each such ring at the fraction of the longitudinal span traversed. The kernel checks those crossings as well as the vertices. Each resulting polygon has affine displacement, so these checks cover its interior too. The fine and coarse diagonals meet only at endpoints. A tapered tube test demonstrates why checking vertices alone would understate the error.
