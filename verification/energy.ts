import assert from 'node:assert/strict'
import { coastingBrush } from '../examples/paired-brush.js'
import { evaluate } from '../src/scene.js'
import { openPhysics, type EnergyReading as Reading } from '../src/sdk.js'
import { literals } from '../src/physics/lean-values.js'

function budget(a: Reading, b: Reading) {
  const terms = (r: Reading) => [
    r.rigidKineticJ,
    r.fiberKineticJ,
    r.springJ,
    r.fiberSpringJ,
    r.gravityJ,
    r.inputJ,
    r.forceWorkJ,
    r.torqueWorkJ,
  ]
  const left = terms(a),
    right = terms(b)
  const { scale, vector } = literals([...left, ...right])
  return 'Energy.withinNanojoule ' + scale + ' ' + vector(left) + ' ' + vector(right)
}

export async function* energyChecks() {
  for (const backend of ['native', 'rapier'] as const) {
    const scene = coastingBrush(backend, 1e-6)
    scene.physics!.substeps = 8
    const samples: Reading[] = []
    const world = await openPhysics(evaluate(scene), { onEnergy: (r) => samples.push(r) })
    try {
      for (let tick = 1; tick <= 12; tick++) world.step()
      assert.equal(samples.length, 96)
      for (let i = 88; i < 96; i++) {
        const a = samples[i - 1],
          b = samples[i]
        const name = backend + 'Energy12_' + (i - 87)
        yield 'theorem ' + name + ' : ' + budget(a, b) + ' = true := by decide +kernel'
        if (i === 89) {
          // Keep the reported total and residual unchanged, corrupt only the spring reading.
          const bad = { ...b, fiberSpringJ: b.fiberSpringJ + 1e-4 }
          yield 'example : ' + budget(a, bad) + ' = false := by decide +kernel'
          yield '#print axioms ' + name
        }
      }
    } finally {
      world.free()
    }
  }
}
