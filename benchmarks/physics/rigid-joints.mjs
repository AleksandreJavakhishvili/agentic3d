// End-to-end stepping including host-side packet preparation and readback.
// Fresh worlds for each trial, excluding scene evaluation and startup.
import { evaluate, openPhysics } from '../../src/sdk.ts'
import dial from '../../examples/dial-catch.json' with { type: 'json' }
import trip from '../../examples/return-trip.json' with { type: 'json' }

import arcade from '../../examples/sun-arcade.json' with { type: 'json' }
import crossing from '../../examples/crossing.json' with { type: 'json' }

const ticks = 200
for (const scene of process.argv.includes('--paths') ? [arcade, crossing] : [trip, dial]) {
  const frame = evaluate({ ...scene, physics: { ...scene.physics, backend: 'native' } })
  const samples = []
  for (let trial = 0; trial < 15; trial++) {
    const world = await openPhysics(frame)
    try {
      const start = performance.now()
      for (let tick = 0; tick < ticks; tick++) world.step()
      if (trial >= 4) samples.push(performance.now() - start)
    } finally {
      world.free()
    }
  }
  samples.sort((a, b) => a - b)
  console.log(JSON.stringify({ scene: scene.name, ticks, medianMs: samples[5], samples }))
}
