import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import scene from '../examples/glancing.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

test('native frictionless spheres match the oblique two-body solution', async () => {
  // Back up one free-flight step from first touch at centers 0 and 2n.
  const n = [2 / 7, -3 / 7, 6 / 7]
  const a = [18, -6, 9]
  const b = [-12, 3, 2]
  const closing = n.reduce((sum, x, i) => sum + x * (a[i] - b[i]), 0)

  for (const [ma, mb] of [
    [1, 1],
    [1, 4],
    [3, 2],
  ]) {
    for (const restitution of [0, 0.4, 1]) {
      const { parts, physics } = structuredClone(scene)
      parts.left.position = a.map((v) => -v * physics.dt)
      parts.right.position = b.map((v, i) => 2 * n[i] - v * physics.dt)
      const body = { ...physics.bodies.left, restitution }
      const left = { ...body, mass: ma, velocity: a }
      const right = { ...body, mass: mb, velocity: b }
      physics.bodies = { left, right }
      const frame = evaluate({ ...scene, parts, physics })
      const { frames } = await simulate(frame, 1, 1, { observe: ['left', 'right'] })
      const label = JSON.stringify({ ma, mb, restitution })
      assert.deepEqual(frames[1].contacts, [['left', 'right']], label)

      // Only normal speeds change. Momentum conservation gives opposite
      // impulses, and reversing the closing speed to -e*closing fixes J.
      const impulse = ((1 + restitution) * closing) / (1 / ma + 1 / mb)
      for (const [id, initial, delta] of [
        ['left', a, -impulse / ma],
        ['right', b, impulse / mb],
      ] as const) {
        const { velocityMmS, spinRadS } = frames[1].motion![id]
        for (const [i, x] of n.entries()) {
          const expected = initial[i] + delta * x
          const context = `${label} ${id} axis ${i}`
          assert.ok(
            Math.abs(velocityMmS[i] - expected) < 1e-9,
            `${context} velocity ${velocityMmS[i]} vs ${expected}`,
          )
          assert.ok(Math.abs(spinRadS[i]) < 1e-9, `${context} spin ${spinRadS[i]}`)
        }
      }
    }
  }
})
