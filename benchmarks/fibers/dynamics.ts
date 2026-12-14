import { createHash } from 'node:crypto'
import { deepStrictEqual } from 'node:assert'
import reference from './dynamics.json' with { type: 'json' }
import { brushScene } from '../../examples/brush.js'
import { readFile, writeFile } from 'node:fs/promises'
import { evaluate, openPhysics, motionFrames } from '../../src/sdk.js'
import { traceImage } from '../../src/tracer.js'

const source = JSON.parse(await readFile('../Pip fibers.json', 'utf8'))
const scene = evaluate(source).scene
for (const layer of Object.values(scene.fibers!)) layer.dynamics = { frequencyHz: 18, damping: 18 }
const frame = evaluate({ ...scene, physics: { backend: 'native', bodies: {}, dt: 1 / 120 } })
// Keep comparisons separate from the timed path. Hash all XYZ components
// at every tick, including each strand's root and middle rings.
if (process.argv.includes('--verify')) {
  const hashes: Record<string, string> = {}
  const rotating = brushScene()
  rotating.animation!.tracks.push({
    target: 'parts.carriage.rotation',
    keys: [
      { time: 0, value: [0, 0, 0] },
      { time: 1, value: [70, 48, 120] },
    ],
  })
  for (const [label, example] of Object.entries({ brush: brushScene(), rotating, pip: frame.scene })) {
    const run = await openPhysics(evaluate(example))
    try {
      const hash = createHash('sha256')
      for (let i = 0; i < 120; i++) {
        run.step()
        for (const name of Object.keys(example.fibers!)) {
          const positions = run.strandGeometry(name).positions
          hash.update(Buffer.from(Float64Array.from(positions).buffer))
        }
      }
      hashes[label] = hash.digest('hex')
    } finally {
      run.free()
    }
  }
  console.log(hashes)
  deepStrictEqual(
    hashes,
    reference.vertexHashes,
    'Strand coordinates differ from the recorded run. Check the scene, runtime and motion.',
  )
} else await benchmark()

async function benchmark() {
  const sample = process.argv.includes('--sample')
  const world = await openPhysics(frame)
  try {
    const timings = []
    let meshMs = 0
    for (let tick = 0; tick < 120; tick++) {
      const start = performance.now()
      world.step()
      const stepped = performance.now()
      timings.push(stepped - start)
      if (sample && (tick + 1) % 4 === 0) {
        for (const name of Object.keys(frame.scene.fibers!)) world.strandGeometry(name)
        meshMs += performance.now() - stepped
      }
    }
    timings.sort((a, b) => a - b)
    const stats = Object.values(world.strandState())
    const totalMs = timings.reduce((a, b) => a + b, 0)
    console.log({
      layers: stats.length,
      strands: stats.reduce((n, s) => n + s.count, 0),
      maxTipDisplacementMm: Math.max(...stats.map((s) => s.maxTipDisplacementMm)),
      medianStepMs: (timings[59] + timings[60]) / 2,
      totalMs,
      ...(sample ? { meshMs, combinedMs: totalMs + meshMs } : {}),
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
}
