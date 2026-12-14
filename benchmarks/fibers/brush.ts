import { writeFile, copyFile } from 'node:fs/promises'
import { pairedBrush } from '../../examples/paired-brush.js'
import { brushScene } from '../../examples/brush.js'
import { evaluate, glb, motionFrames, openPhysics } from '../../src/sdk.js'
import { traceImage } from '../../src/tracer.js'
import { makeMovie } from '../../src/movie.js'

const paired = process.argv.includes('--paired')
const scene = (paired ? pairedBrush : brushScene)(
  process.argv.includes('--rapier') ? 'rapier' : 'native',
)
const ccd = process.argv.includes('--ccd')
const contact = process.argv.includes('--contact') || (!paired && ccd)
if (ccd)
  for (const layer of Object.values(scene.fibers!))
    Object.assign(layer.dynamics!, { ccd: true, collisionIterations: 12 })
if (contact) for (const layer of Object.values(scene.fibers!)) layer.dynamics!.selfCollision = true
const name = paired ? 'coarse' : 'pile'
const frame = evaluate(scene)
const world = await openPhysics(frame)
try {
  const rest = world.strandGeometry(name).positions
  for (let tick = 1; tick <= 144; tick++) {
    world.step()
    if (![20, 37, 144].includes(tick)) continue
    const xyz = world.strandGeometry(name).positions
    let sum = 0
    for (let i = 18; i < xyz.length; i += 21) sum += xyz[i] - rest[i]
    console.log({ tick, meanTipXmm: (sum * 21) / xyz.length, ...world.strandState()[name] })
  }
} finally {
  world.free()
}
const stem =
  (paired ? '../Opposing brushes' : contact ? '../Brush Contact' : '../Brush') + (ccd ? ' CCD' : '')
await writeFile(stem + '.json', JSON.stringify(scene, null, 2) + '\n')
const quality = { toneMapping: 'filmic', sampler: 'progressive', denoise: true } as const
for await (const f of motionFrames(
  paired ? { ...scene, camera: { ...scene.camera, span: 24 } } : scene,
  [(paired ? 20 : 37) / 120],
)) {
  const { png } = await traceImage(f, { ...quality, width: 960, height: 600, samples: 96 })
  await writeFile(stem + '.png', png)
}
await writeFile(stem + '.glb', await glb(frame, { motion: { fps: 60 } }))
if (process.argv.includes('--movie')) {
  const { path } = await makeMovie(scene, 1, {
    ...quality,
    width: 800,
    height: 500,
    fps: 60,
    samples: 24,
  })
  await copyFile(path, stem + '.mp4')
}
