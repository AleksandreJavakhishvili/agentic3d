import { coastingBrush } from '../examples/paired-brush.js'
import { evaluate } from '../src/scene.js'
import { openPhysics } from '../src/physics.js'
import { carrierPredicate } from '../src/physics/carrier-certificate.js'
import assert from 'node:assert/strict'

export async function* carrierChecks() {
  const scene = coastingBrush('native', 1e-6)
  const w = await openPhysics(evaluate(scene))
  try {
    let changed = false
    for (let tick = 1; tick <= 40; tick++) {
      const before = { lower: w.motion('lower'), upper: w.motion('upper') }
      w.step()
      for (const [name, layer] of [
        ['lower', 'coarse'],
        ['upper', 'fine'],
      ] as const) {
        const a = before[name],
          b = w.motion(name)
        const { body, newtons, torqueNmm } = w.strandLoad(layer)!
        assert.equal(body, name)
        const config = scene.physics!.bodies[name]
        assert.ok(config.type === 'dynamic' && config.shape === 'box')
        const dims = scene.parts![name].dimensions
        const accepts = (force: typeof newtons, torque: typeof torqueNmm) =>
          carrierPredicate(
            { mass: config.mass, shape: config.shape, dimensions: dims, dt: w.dt },
            { before: a, after: b, loads: [{ name: layer, newtons: force, torqueNmm: torque }] },
          )
        yield (
          'theorem ' + name + tick + ' : ' + accepts(newtons, torqueNmm) + ' = true := by decide +kernel'
        )
        if (!changed && Math.min(Math.hypot(...newtons), Math.hypot(...torqueNmm)) > 1e-6) {
          // Keep the observed motion but remove one of the applied loads.
          const zero: typeof newtons = [0, 0, 0]
          for (const bad of [accepts(zero, torqueNmm), accepts(newtons, zero)]) {
            yield 'example : ' + bad + ' = false := by decide +kernel'
          }
          changed = true
        }
      }
    }
    assert.ok(changed)
  } finally {
    w.free()
  }
}
