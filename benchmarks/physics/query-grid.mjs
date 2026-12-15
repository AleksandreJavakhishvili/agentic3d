import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { evaluate, openPhysics } from '../../src/sdk.ts'
import example from '../../examples/physics.json' with { type: 'json' }

const parts = {},
  bodies = {}
for (let i = 0; i < 512; i++) {
  const name = 'tile' + i
  const shape = ['sphere', 'box', 'cylinder'][i % 3]
  parts[name] = {
    shape,
    dimensions: [6, 6, 6],
    position: [20 * (i % 16), 20 * Math.floor(i / 16), 0],
    rotation: [0, 0, i % 90],
    material: 'brass',
  }
  bodies[name] = { shape, type: 'fixed' }
}
const world = await openPhysics(evaluate({ ...example, parts, physics: { backend: 'native', bodies } }))
try {
  for (const kind of ['castRays', 'castShapes']) {
    const queries = Array.from({ length: kind === 'castRays' ? 128 : 32 }, (_, i) => ({
      origin: [20 * (i % 16), 20 * Math.floor(i / 4) + (i % 2) * 10, 30],
      direction: [0, 0, -1],
      maxDistance: 60,
      ...(kind === 'castShapes'
        ? { shape: { type: 'box', halfExtents: [1, 2, 2], rotation: [20, 10, 25] } }
        : {}),
    }))
    const sample = world[kind](queries)
    sample.forEach((hit, i) =>
      assert.equal(hit?.body, i % 2 ? undefined : 'tile' + ((i % 16) + 16 * Math.floor(i / 4))),
    )
    const digest = createHash('sha256').update(JSON.stringify(sample)).digest('hex')
    const timings = []
    const batches = 40
    for (let round = 0; round < 8; round++) {
      let count = 0
      const start = performance.now()
      for (let j = 0; j < batches; j++) count += world[kind](queries).filter(Boolean).length
      const ms = performance.now() - start
      assert.equal(count, (batches * queries.length) / 2)
      if (round) timings.push(ms)
    }
    console.log(
      JSON.stringify({
        node: process.version,
        kind,
        digest,
        queries: batches * queries.length,
        medianMs: timings.toSorted((a, b) => a - b)[3],
      }),
    )
  }
} finally {
  world.free()
}
