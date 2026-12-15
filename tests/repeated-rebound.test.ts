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

function drop(
  mesh: boolean,
  shape: string,
  hz: number,
  g: number,
  e: number,
  gap = height,
  velocity = [0, 0, 0],
) {
  const surface = { friction: 0, restitution: e }
  return openPhysics(
    evaluate({
      ...template,
      ...(mesh
        ? {
            assets: {
              plane: {
                positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
                indices: [0, 1, 2, 0, 2, 3],
              },
            },
          }
        : {}),
      parts: {
        ball: {
          shape,
          material: 'brass',
          dimensions: [200, 200, 200],
          position: [0, 0, gap + radius],
        },
        floor: {
          ...(mesh ? { shape: 'mesh', asset: 'plane' } : { shape: 'box' }),
          material: 'slate',
          dimensions: [2000, 2000, mesh ? 1 : 200],
          position: [0, 0, mesh ? 0 : -100],
        },
      },
      physics: {
        backend: 'native',
        contactTiming: 'entry',
        gravity: [0, 0, -g],
        dt: 1 / hz,
        substeps: 1,
        bodies: {
          ball: { shape, type: 'dynamic', velocity, ...surface },
          floor: {
            shape: 'box',
            type: 'fixed',
            ...(mesh ? { contactSurface: 'mesh' } : {}),
            ...surface,
          },
        },
      },
    }),
  )
}

for (const mesh of [false, true])
  for (const shape of ['sphere', 'box', 'cylinder']) {
    test(
      'repeated vertical impacts and settling for ' + shape + (mesh ? ' on mesh' : ' on box'),
      async () => {
        for (const [hz, e, g] of [
          [60, 0.8, 9810],
          [120, 0.8, 9810],
          [60, 0.5, 9810],
          [90, 1, 4200],
        ]) {
          const world = await drop(mesh, shape, hz, g, e)
          try {
            for (let tick = 1; tick <= 5 * hz; tick++) {
              world.step()
              const { centerMm, velocityMmS } = world.motion('ball')
              const z = centerMm[2] - radius
              const error = Math.abs(z - reference(tick / hz, g, e))
              assert.ok(error < 1e-6, `${hz} Hz, e=${e}, tick ${tick}, error ${error} mm`)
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
      },
    )

    test(
      'two returns within one tick preserve tangential travel for ' +
        shape +
        (mesh ? ' on mesh' : ' on box'),
      async () => {
        // With 16 mm/s launch speed and 8000 mm/s² gravity the period is
        // 4 ms. Each 10 ms sample alternates between the apex and the floor.
        const world = await drop(mesh, shape, 100, 8000, 1, 0, [40, 0, 16])
        try {
          for (let i = 1; i <= 15; i++) {
            world.step()
            const { centerMm, velocityMmS } = world.motion('ball')
            assert.ok(Math.abs(centerMm[0] - 0.4 * i) < 1e-6)
            assert.ok(
              Math.abs(centerMm[2] - radius - (i % 2 ? 0.016 : 0)) < 1e-6,
              JSON.stringify({ i, centerMm }),
            )
            if (i % 2) assert.ok(Math.abs(velocityMmS[2]) < 1e-5)
          }
        } finally {
          world.free()
        }
      },
    )
  }
