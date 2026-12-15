// Whole-world timing and deterministic samples for the two-link brush fixture.
import { createHash } from 'node:crypto'
import { pressScene } from '../../examples/press.ts'
import { evaluate, openPhysics } from '../../src/sdk.ts'
for (const count of [120, 513]) {
  const scene = pressScene(true)
  scene.fibers.brush.count = count
  if (process.argv.includes('--ccd')) scene.fibers.brush.dynamics.ccd = true
  const frame = evaluate(scene)
  const samples = []
  let digest
  for (let run = 0; run < 6; run++) {
    const world = await openPhysics(frame)
    try {
      const hash = createHash('sha256')
      let ms = 0
      for (let tick = 1; tick <= 240; tick++) {
        const start = performance.now()
        world.step()
        ms += performance.now() - start
        if (tick % 20 === 0) {
          hash.update(JSON.stringify([world.strandNodes('brush'), world.strandState()]))
        }
      }
      const output = hash.digest('hex')
      if (digest && output !== digest) throw Error('Non-repeatable strand motion')
      digest = output
      if (run) samples.push(ms)
    } finally {
      world.free()
    }
  }
  console.log(JSON.stringify({ count, medianMs: samples.sort((a, b) => a - b)[2], digest }))
}
