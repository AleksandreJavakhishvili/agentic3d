import { readFile, writeFile } from 'node:fs/promises'
import { evaluate, openPhysics, motionFrames } from '../../src/sdk.js'
import { traceImage } from '../../src/tracer.js'

const source = JSON.parse(await readFile('../Pip fibers.json', 'utf8'))
const scene = evaluate(source).scene
for (const layer of Object.values(scene.fibers!)) layer.dynamics = { frequencyHz: 18, damping: 18 }
const frame = evaluate({ ...scene, physics: { backend: 'native', bodies: {}, dt: 1 / 120 } })
const world = await openPhysics(frame)
try {
  const timings = []
  for (let tick = 0; tick < 120; tick++) {
    const start = performance.now()
    world.step()
    timings.push(performance.now() - start)
  }
  const stats = Object.values(world.strandState())
  console.log({
    layers: stats.length,
    strands: stats.reduce((n, s) => n + s.count, 0),
    maxTipDisplacementMm: Math.max(...stats.map((s) => s.maxTipDisplacementMm)),
    medianStepMs: timings.sort((a, b) => a - b)[60],
    totalMs: timings.reduce((a, b) => a + b, 0),
  })
} finally {
  world.free()
}
await writeFile('../Pip dynamics.json', JSON.stringify(frame.scene, null, 2) + '\n')
if (process.argv.includes('--render')) {
  for await (const shot of motionFrames(frame.scene, [1])) {
    const { png } = await traceImage(shot, {
      width: 1024,
      height: 1024,
      samples: 64,
      backend: process.argv.includes('--cpu') ? 'cpu' : 'metal',
      denoise: true,
      sampler: 'progressive',
      toneMapping: 'filmic',
    })
    await writeFile('../Pip dynamics.png', png)
  }
}
