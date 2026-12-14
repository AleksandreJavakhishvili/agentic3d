import { clearance } from './clearance.js'
import { writeFile, copyFile } from 'node:fs/promises'
import { catchScene } from '../../examples/catch.js'
import { evaluate, glb, motionFrames } from '../../src/sdk.js'
import { simulate } from '../../src/physics.js'
import { traceImage } from '../../src/tracer.js'
import { makeMovie } from '../../src/movie.js'

const stem = '../Catch'
for (const substeps of [1, 6]) {
  const scene = catchScene()
  scene.physics!.substeps = substeps
  console.log({ substeps, ...(await clearance(scene)) })
}
for (const mode of ['loaded', 'empty', 'filtered']) {
  const scene = catchScene()
  if (mode === 'empty') scene.physics!.bodies = {}
  if (mode === 'filtered') scene.physics!.cloth!.net.collidesWith = []
  const { frames } = await simulate(evaluate(scene), 240, 24)
  const last = frames.at(-1)!
  console.log(mode, last.cloth!.net, last.transforms.marble?.[14], last.contacts)
}
const scene = catchScene()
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
