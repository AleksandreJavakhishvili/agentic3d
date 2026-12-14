import { coastingBrush } from '../examples/paired-brush.js'
import { evaluate } from '../src/scene.js'
import { openPhysics, type PhysicsWorld } from '../src/physics.js'
import { literals } from '../src/physics/lean-values.js'
import assert from 'node:assert/strict'

type Motion = ReturnType<PhysicsWorld['motion']>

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
        const values = [config.mass, w.dt, ...dims, ...newtons, ...torqueNmm, 0]
        for (const state of [a, b])
          values.push(...state.velocityMmS, ...state.spinRadS, ...state.orientation)
        const { scale, literal, vector } = literals(values)
        const motion = (m: Motion) =>
          '⟨' +
          [
            vector(m.velocityMmS),
            vector(m.spinRadS),
            vector(m.orientation.slice(0, 3)),
            literal(m.orientation[3]),
          ].join(',') +
          '⟩'
        const prefix =
          'Carrier.accepts ' +
          [scale, literal(config.mass), literal(w.dt), vector(dims), motion(a), motion(b)].join(' ')
        const accepts = (f: number[], t: number[]) => prefix + ' ' + vector(f) + ' ' + vector(t)
        yield (
          'theorem ' + name + tick + ' : ' + accepts(newtons, torqueNmm) + ' = true := by decide +kernel'
        )
        if (!changed && Math.min(Math.hypot(...newtons), Math.hypot(...torqueNmm)) > 1e-6) {
          // Keep the observed motion but remove one of the applied loads.
          const zero = [0, 0, 0]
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
