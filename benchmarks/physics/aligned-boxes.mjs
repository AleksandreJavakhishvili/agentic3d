import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../../src/sdk.ts'
import example from '../../examples/physics.json' with { type: 'json' }

// Include schema parsing, matrix sampling and hit construction for each batch.
const body = { shape: 'box', dimensions: [6, 6, 6], position: [0, 0, 0], material: 'brass' }
const world = await openPhysics(
  evaluate({
    ...example,
    parts: { body },
    physics: { backend: 'native', bodies: { body: { shape: 'box', type: 'fixed' } } },
  }),
)
try {
  const margin = process.argv.includes('--rounded') ? 1 : 0
  const half = 2 - margin
  const queries = Array.from({ length: 32 }, (_, i) => ({
    shape: { type: 'box', halfExtents: [half, half, half] },
    margin,
    origin: [-10, i * 0.4 - 6, 0],
    direction: [1, 0, 0],
    maxDistance: 20,
  }))
  const timings = []
  const batches = 2000
  for (let round = 0; round < 8; round++) {
    let hits = 0
    const start = performance.now()
    for (let i = 0; i < batches; i++) hits += world.castShapes(queries).filter(Boolean).length
    const elapsed = performance.now() - start
    assert.equal(hits, 25 * batches)
    if (round) timings.push(elapsed)
  }
  console.log(
    JSON.stringify({
      node: process.version,
      margin,
      castsPerRound: batches * queries.length,
      medianMs: timings.toSorted((a, b) => a - b)[3],
      timings,
    }),
  )
} finally {
  world.free()
}
