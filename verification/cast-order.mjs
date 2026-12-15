import { readFileSync } from 'node:fs'
import { evaluate, openPhysics } from '../src/sdk.ts'
import example from '../examples/physics.json' with { type: 'json' }

const cases = JSON.parse(readFileSync(0, 'utf8'))
const results = []
for (const { centers, query, target = 'box' } of cases) {
  const parts = {}
  const bodies = {}
  for (const [name, position] of Object.entries(centers)) {
    parts[name] = { shape: target, position, dimensions: [6, 6, 6], material: 'brass' }
    bodies[name] = { type: 'fixed', shape: target }
  }
  const world = await openPhysics(
    evaluate({ ...example, parts, physics: { backend: 'native', bodies } }),
  )
  try {
    const {
      castHits: [hit],
    } = world.castReport([{ ...query, verify: true }])
    results.push(hit)
  } finally {
    world.free()
  }
}
process.stdout.write(JSON.stringify(results))
