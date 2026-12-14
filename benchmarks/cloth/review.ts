import { foldScene } from '../../examples/fold.js'
import { measureFold } from './fold.js'
import { layersScene } from '../../examples/layers.js'
import { measureLayers } from './layers.js'
import { clearance } from './clearance.js'
import { writeFile, copyFile } from 'node:fs/promises'
import { catchScene } from '../../examples/catch.js'
import { evaluate, glb, motionFrames } from '../../src/sdk.js'
import { simulate } from '../../src/physics.js'
import { traceImage } from '../../src/tracer.js'
import { makeMovie } from '../../src/movie.js'

const native = process.argv.includes('--native')
const layers = process.argv.includes('--layers')
const fold = process.argv.includes('--fold')
const stem = fold ? '../Fold' : layers ? '../Layers' : native ? '../Native Catch' : '../Catch'
function makeScene() {
  const scene = catchScene()
  if (native) scene.physics!.backend = 'native'
  return scene
}
if (fold) for (const enabled of [false, true]) console.log({ enabled, ...(await measureFold(enabled)) })
else if (layers) console.log(await measureLayers())
else {
  for (const substeps of [1, 6]) {
    const scene = makeScene()
    scene.physics!.substeps = substeps
    console.log({ substeps, ...(await clearance(scene)) })
  }
  for (const mode of ['loaded', 'empty', 'filtered']) {
    const scene = makeScene()
    if (mode === 'empty') scene.physics!.bodies = {}
    if (mode === 'filtered') scene.physics!.cloth!.net.collidesWith = []
    const { frames } = await simulate(evaluate(scene), 240, 24)
    const last = frames.at(-1)!
    console.log(mode, last.cloth!.net, last.transforms.marble?.[14], last.contacts)
  }
}
const scene = fold ? foldScene() : layers ? layersScene() : makeScene()
await writeFile(stem + '.json', JSON.stringify(scene, null, 2) + '\n')
const quality = { toneMapping: 'filmic', sampler: 'progressive', denoise: true } as const
for await (const frame of motionFrames(scene, [0.1])) {
  const { png } = await traceImage(frame, { ...quality, width: 960, height: 720, samples: 96 })
  await writeFile(stem + '.png', png)
}
await writeFile(stem + '.glb', await glb(evaluate(scene), { motion: { fps: 60 } }))
if (process.argv.includes('--movie')) {
  const { path } = await makeMovie(scene, 1, {
    ...quality,
    width: 800,
    height: 600,
    fps: 60,
    samples: 32,
  })
  await copyFile(path, stem + '.mp4')
}
