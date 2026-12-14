# Portable shots

Use **Scene → GLB** in the desktop or browser reviewer. Selecting a render exports its saved model, materials, camera, lights and aspect ratio, including temporary edits. Live preview uses the authored camera at 4:3. Orbiting changes only the viewport. The JSON button keeps the source construction parameters.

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

With shot enabled, the camera and spotlight proxies can move. Zoom, exposure and light power stay at their initial values. The export manifest, compile_glb result and animation extras list these source tracks under `staticTracks`. The editable scene.json retains all original curves and simulation parameters.

## Reviewing motion

Open **Live 3D** on a revision with animation or physics. Play or drag the slider to request sampled poses once. Pause holds the current frame. Orbit or Fit all takes manual control of the camera. Reset view resumes camera tracking. Stop returns to the authored pose. The Lighting panel follows the sampled light positions, power and exposure. Its command uses the sampled time and authored camera, even after manual orbit. A saved PNG or revision change ends playback.

The timeline previews up to 60 seconds at 30 samples per second, or three seconds for physics alone. It caps preview data at 100,000 node samples. The static contact shadow is hidden during motion. The timeline GLB button exports transforms over this interval with the GLB limitations above. The Scene drawer still exports the source project and static GLB.

For an editable still at a given time, run these commands on a motion revision.

```sh
npm run -s x sample '{"time":0.2,"freeze":true}'
npm run -s x render '{"time":0.2,"freeze":true,"width":800,"height":600}'
```

Both share the SDK function `freezeMotion(scene, time)`. The returned scene removes animation, game rules and physics. Simulated assemblies expand prefab instances and flatten parents into world poses. The poses must fit the scene's coordinate limits. The source revision is unchanged. Omit freeze for the original keyframe-only sampling behavior.
