import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { openPhysics } from '../src/physics.js'
import { evaluate } from '../src/scene.js'
import template from '../examples/physics.json' with { type: 'json' }

const height = 1000,
  radius = 100

// Flight durations after the first drop form a geometric progression.
function reference(t: number, g: number, e: number) {
  const drop = Math.sqrt((2 * height) / g)
  if (t < drop) return height - (g * t * t) / 2
  let elapsed = t - drop
  if (elapsed >= (2 * drop * e) / (1 - e)) return 0
  let flight = 2 * drop * e
  while (elapsed > flight && flight > 1e-10) {
    elapsed -= flight
    flight *= e
  }
  return (g * elapsed * (flight - elapsed)) / 2
}

for (const shape of ['sphere', 'box', 'cylinder']) {
  test('repeated vertical impacts and settling for ' + shape, async () => {
    for (const [hz, e, g, tolerance] of [
      [60, 0.8, 9810, 0.06],
      [120, 0.8, 9810, 0.002],
      [60, 0.5, 9810, 0.015],
      [90, 1, 4200, 1e-6],
    ]) {
      const surface = { friction: 0, restitution: e }
      const world = await openPhysics(
        evaluate({
          ...template,
          parts: {
            ball: {
              shape,
              material: 'brass',
              dimensions: [200, 200, 200],
              position: [0, 0, height + radius],
            },
            floor: {
              shape: 'box',
              material: 'slate',
              dimensions: [2000, 2000, 200],
              position: [0, 0, -100],
            },
          },
          physics: {
            backend: 'native',
            contactTiming: 'entry',
            gravity: [0, 0, -g],
            dt: 1 / hz,
            substeps: 1,
            bodies: {
              ball: { shape, type: 'dynamic', ...surface },
              floor: { shape: 'box', type: 'fixed', ...surface },
            },
          },
        }),
      )
      try {
        for (let tick = 1; tick <= 5 * hz; tick++) {
          world.step()
          const { centerMm, velocityMmS } = world.motion('ball')
          const z = centerMm[2] - radius
          const error = Math.abs(z - reference(tick / hz, g, e))
          assert.ok(error < tolerance, `${hz} Hz, e=${e}, tick ${tick}, error ${error} mm`)
          if (e === 1) assert.ok(Math.abs(z + velocityMmS[2] ** 2 / (2 * g) - height) < 1e-6)
          if (e < 1 && tick > 4.5 * hz) {
            assert.ok(Math.abs(z) < 1e-7)
            assert.ok(Math.abs(velocityMmS[2]) < 1e-7)
          }
        }
      } finally {
        world.free()
      }
    }
  })
}
