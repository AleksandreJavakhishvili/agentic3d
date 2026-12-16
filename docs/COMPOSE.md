# Author an assembly

For the [flange](../examples/flange.json), use `plate(material, position, options, rotation?)` from `compose`. The [pattern options](MODELING.md#perforated-plates) keep hole spacing and minimum web editable.

For a fresh artist task, include the output of `npm run -s brief -- studies/radio/make.ts` in the initial message along with the requested script path and art direction. This command prints a runnable TypeScript example and API notes. It creates no files and needs no model or database. Use a path inside the repository with simple directory and file names. Run the finished script from its own directory, for example `cd studies/radio && node --import tsx make.ts`. Use a separate output directory per study to avoid replacing previous results.

Save as `make.ts` in the studio root. Run `node --import tsx make.ts` in a disposable output directory or give `save` an existing destination directory as its fifth argument. Paths default to the working directory.

```ts
import { compose } from './src/compose.js'
const { mat, add, box, tube, light, save } = compose('Loop')
mat('ink', '#233044', 0.4)
mat('gold', '#f2b455', 0.22, 'metal')
box('ink', [0, 0, 0.2], [4, 3, 0.4], 0.1)
add('sphere', 'gold', [0, 0, 1.6], [1, 1, 1])
tube('gold', Array.from({length:49}, (_, i) => {
  const t = Math.PI*i/24
  return [1.15*Math.cos(t), 0, 1.6+1.15*Math.sin(t)]
}), 0.09)
light([-4, -5, 8], 5, 900, '#fff2df')
light([3, 4, 5], 3, 500)
await save([3, -15, 6], [0, 0, 1.5], 5)
```

Z up, front −Y, mm. `add(shape, material, center, fullDimensions, rotationXYZDegrees?)` returns a part ID. Use box, sphere, cylinder, cone or a [shape object](MODELING.md). Cylinder and cone axes run along Z. The rounded `box` helper caps its radius at 49.9% of the shortest side. `tube` takes 2–128 world points and a radius or one radius per point. For open paths, `tube` and `bandedTube` take an optional fourth argument like `['flat', 'round']` for the start and end. Round caps extend one radius beyond the endpoint. Both ends default to flat. Repeat the first point and radius to close a loop. Avoid tight bends and crossing spans.

`light(position, size, power, hex?, target?)` defaults to white aimed at the camera target. `save(eye, target, span, options?, dir?)` writes scene.json and result.png, replacing existing files. Defaults are 1024 square, 64 samples, progressive, filmic and denoised. Set `{backend:'metal'}` or `{backend:'cpu'}` for explicit hardware. Use `scene(eye,target,span)` for a portable project without rendering. No history entry is created.

## Part budgets

Static assemblies support up to 2,048 total parts. At most 512 can be parented, custom mesh, procedural, prefab-expanded or fiber parts combined. The remaining detail must be directly authored root boxes, cones, cylinders or spheres. These reuse primitive meshes. Rounded boxes and tubes count as procedural shapes. Scenes with physics, animation or game rules retain a 512-part total limit. Rendering still has a separate four-million-triangle ceiling.

## Joined paths

Use `skin(material, paths, smooth = 0, resolution = 48)` to make an editable [blend](MODELING.md) in world coordinates. Each point gives X, Y, Z and radius. A single point makes a sphere. Add overlapping paths for branches. The returned part keeps the original strokes and one shared material. The helper measures the generated mesh to set its placement, so it incurs an extra tessellation during authoring.

```ts
const { mat, skin } = compose('Twig')
skin(mat('bark', '#764329'), [
  [[0, 0, 0, .35], [0, 0, 2, .28], [.3, 0, 4, .2]],
  [[0, 0, 2, .24], [-1, 0, 3, .17]]
], .15)
```

Use at most 32 segments total. Each radius must cover at least 1.5 grid cells. Increase resolution up to 96 for thin details. Smoothing can bridge narrow gaps. Disjoint paths can leave separate shells.

Use the ID returned by `mat` when referring to a label with spaces. For example, `mat('Dark oak', '#422200')` returns `Dark_oak`. The helper trims whitespace and converts internal whitespace runs to underscores. Duplicate IDs are rejected. A zero fillet in `box` produces a sharp primitive.

## Floor placement

Use a box ID to seat a static product before saving and rendering. Keep the floor flat and large enough for the whole selection. Run `npm run rigid:build` first.

```ts
const floor = add('box', mat('floor', '#d3d1cb'), [0, 0, -2], [100, 100, 4])
const shot = await save([3, -15, 6], [0, 0, 1.5], 5, { ground: { floor } })
console.log(shot.ground)
```

The saved scene and PNG use the same corrected placement. The builder keeps the authored coordinates. By default every other part moves together, including any backdrop. Set `ground: { floor, parts: [body, lid] }` to limit the selection. See [assembly grounding](MODELING.md#place-an-assembly-on-a-floor) for limits.

## Automatic exposure

Build the Rust bindings with `npm run rigid:build` before metering. Pass `autoExposure: true` to meter the full model. For a product against a large studio floor or wall, try `autoExposure: { objects: 'auto' }`. The returned `excludedBackdrop` reports the object ID that the meter ignored, or null if it used the whole model. For exact control, select the subject with IDs returned by the builder. This example ignores the backdrop when choosing exposure. Lighting and reflections still include it.

```ts
const { mat, add, light, save } = compose('Studio')
const subject = add('sphere', mat('clay', '#b75136'), [0, 0, 1], [2, 2, 2])
add('box', mat('paper', '#fff7e7'), [0, 2, 1], [9, 0.1, 9])
light([-3, -3, 6], 3, 80)
await save([0, -6, 2], [0, 0, 1], 3, { autoExposure: { objects: [subject] } })
```

Use panel power from 0 through 1,000,000. Automatic exposure accepts `targetLuma` on the 0–255 scale (default 145). The result includes foreground `metrics` and `baseline` at zero stops. The returned exposure is saved in scene.json. For matching catalog variants, pass `{exposure: previous.exposure}` to the next save. Fixed exposure accepts −8 through +8 stops and cannot be combined with active metering. Omitting both options uses zero stops. See [metering](LIGHTING.md#automatic-exposure) for tuning and limitations.

For changing colors along one path, use `bandedTube([red, blue], [[0,0,0], [0,0,3], [1,0,5]], .2)` with material IDs returned by `mat`. Supply one material per span. Consecutive equal IDs form one part. The returned IDs follow path order. See the [coil](../examples/coil.ts) and [joining existing tubes](MODELING.md#continuous-material-bands).

For the native tracers the optional fifth argument to `mat` controls [procedural grain](LIGHTING.md#procedural-surface-grain). For example, `mat('hide', '#783529', 0.45, 'matte', {scale: 0.3, roughness: 0.12, bump: 0.08})` adds small variations in sheen and apparent relief.

For [depth of field](SHOT.md#focus-and-depth-of-field), use `scene(eye, target, span, {aperture: 2})` or `save(eye, target, span, {lens: {aperture: 2}, samples: 128})`. Both focus on the camera target unless the lens also specifies `focusDistance`.

For a catalog render and reusable asset together, pass `{ground:{floor}, product:{exclude:[floor],heightMm:200}}` to `save` as the fourth argument. Use the object ID returned by the floor builder. This adds `product.glb` beside the editable scene and render. Only the exported product is rescaled. See [product export](SHOT.md#product-only-glb).

Add `review: true` inside `product` to get a [standalone interactive review](SHOT.md#standalone-review) of the delivered GLB, with wireframe, studio rotation and download controls.

For closed, open or multi-material tubes, `product: {exclude:[floor], heightMm:200, maxDeviationMm:0.1, review:true}` requests a lighter GLB. Inspect `result.product.detail` for the measured [output-space error and triangle counts](SHOT.md#bounded-detail-reduction).


## Animated assemblies

Run `npm run -s brief -- --motion studies/robot/make.ts` to print a [runnable starter](../examples/motion-starter.ts) with imports relative to that path. The command leaves the target untouched. Agents using CLI or MCP can request `authoring_guide` with `{"topic":"motion"}` for a script at the studio root. The example builds a parented mechanism, exports one named loop, checks the support and moving pointer, and saves an editable scene and GLB to the working directory.

The SDK, `compile_glb`, `export` and playback audit commands accept the optional `interchange` settings shown in the starter. Set `namedMeshes` to object IDs when a consumer expects matching glTF node and mesh names. Shared geometry buffers remain shared. Set `clipName` when delivering an animation and `metalFactor` from zero to one to adjust all exported metal materials. Save these defaults on `scene.interchange` so they survive revisions and JSON handoffs. An edit replaces the entire profile or clears it with `null`. Per-call settings override individual fields without writing history. The exported scene carries the merged profile. The manifest records what applied to that GLB. For example, a static product omits inherited clip naming and keeps only selected mesh names. Explicit requests for absent outputs still fail. Keep the same motion and shot options when reproducing an export.
