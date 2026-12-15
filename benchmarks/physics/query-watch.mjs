import { evaluate, openPhysics } from '../../src/sdk.ts'
import { monitorQueries } from '../../src/physics/monitor.ts'
import example from '../../examples/physics.json' with { type: 'json' }
import assert from 'node:assert/strict'

// A stable pose isolates query preparation and monitoring from integration.
const world = await openPhysics(
  evaluate({ ...example, physics: { ...example.physics, backend: 'native' } }),
)
try {
  const rays = { from: 'marble', direction: [1, 0, -1], arcDegrees: 360, count: 128, maxDistance: 200 }
  const casts = Array.from({ length: 32 }, (_, i) => ({
    from: 'marble',
    direction: [1, i / 32, -1],
    maxDistance: 200,
  }))
  // Keep the same monitor and selection logic. Only the control reader
  // reparses its selected batch on every tick.
  const control = {
    prepareRays: (batch) => () => world.castRays(batch),
    prepareShapes: (batch) => () => world.castShapes(batch),
  }
  assert.deepEqual(world.prepareRays(rays)(), world.castRays(rays))
  assert.deepEqual(world.prepareShapes(casts)(), world.castShapes(casts))
  for (const kind of ['ray', 'cast']) {
    const ticks = 1500
    const trials = [control, world].map((w) => ({
      read: monitorQueries(w, { rays, casts }, { kind, index: 'any', phase: 'change' }),
      ms: [],
    }))
    for (let r = 0; r < 8; r++) {
      for (const { read, ms } of r % 2 ? trials : trials.toReversed()) {
        const start = performance.now()
        for (let i = 1; i <= ticks; i++) assert.equal(read(i), null)
        if (r) ms.push(performance.now() - start)
      }
    }
    const [repeatedMs, preparedMs] = trials.map((t) => t.ms.toSorted((a, b) => a - b)[3])
    console.log(JSON.stringify({ node: process.version, kind, ticks, repeatedMs, preparedMs }))
  }
} finally {
  world.free()
}
