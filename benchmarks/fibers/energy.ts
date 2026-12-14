import { coastingBrush } from '../../examples/paired-brush.js'
import { evaluate, openPhysics } from '../../src/sdk.js'

for (const backend of ['native', 'rapier'] as const) {
  for (const substeps of [1, 2, 4, 8]) {
    const scene = coastingBrush(backend, 1e-6)
    scene.physics!.substeps = substeps
    const world = await openPhysics(evaluate(scene), { energy: true })
    try {
      for (let tick = 0; tick < 120; tick++) world.step()
      const energy = world.energy()!
      console.log(JSON.stringify({ backend, substeps, ...energy }))
      if (energy.peakRise.valueJ >= 1e-9) process.exitCode = 1
    } finally {
      world.free()
    }
  }
}
