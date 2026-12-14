import { catchScene } from '../../examples/catch.js'
import { evaluate, openPhysics } from '../../src/sdk.js'
import { clearance } from './clearance.js'

// Keep mesh sampling and surface-distance checks outside the timed section.
for (const substeps of [1, 6]) {
  const cases = await Promise.all(
    (['native', 'rapier'] as const).map(async (backend) => {
      const scene = catchScene()
      scene.physics!.backend = backend
      scene.physics!.substeps = substeps
      return { backend, frame: evaluate(scene), gap: await clearance(scene), times: [] as number[] }
    }),
  )
  for (let round = 0; round <= 7; round++) {
    for (const { frame, times } of cases.reverse()) {
      const world = await openPhysics(frame)
      try {
        const start = performance.now()
        for (let i = 0; i < 240; i++) world.step()
        const elapsed = performance.now() - start
        if (round) times.push(elapsed)
        if (!world.contacts().some((pair) => pair.includes('net'))) throw Error('Lost load')
      } finally {
        world.free()
      }
    }
  }
  for (const { backend, times, gap } of cases) {
    console.log(JSON.stringify({ backend, substeps, medianMs: times.sort((a, b) => a - b)[3], ...gap }))
  }
}
