import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../src/sdk.js'
import template from '../examples/physics.json' with { type: 'json' }

function rotor(mesh: boolean, shape: string, angle: number, travel: number) {
  const a = (angle * Math.PI) / 180
  // The leading support reaches the wall again at the opposite angle.
  const x = Math.sin(a) + Math.cos(a)
  return openPhysics(
    evaluate({
      ...template,
      assets: {
        plane: { positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], indices: [0, 1, 2, 0, 2, 3] },
      },
      parts: {
        rotor: {
          shape,
          material: 'brass',
          dimensions: [2, 2, 2],
          position: [x, 0, 0],
          rotation: [0, -angle, 0],
        },
        wall: {
          ...(mesh ? { shape: 'mesh', asset: 'plane' } : { shape: 'box' }),
          material: 'slate',
          dimensions: [8, 8, 1],
          rotation: [0, 90, 0],
          position: [mesh ? 0 : -0.5, 0, 0],
        },
      },
      physics: {
        backend: 'native',
        gravity: [0, 0, 0],
        dt: 0.01,
        substeps: 1,
        contactTiming: 'entry',
        bodies: {
          rotor: {
            shape,
            type: 'dynamic',
            angularVelocity: [0, (travel * Math.PI) / 1.8, 0],
            friction: 0,
            restitution: 1,
          },
          wall: {
            shape: 'box',
            type: 'fixed',
            friction: 0,
            restitution: 1,
            ...(mesh ? { contactSurface: 'mesh' } : {}),
          },
        },
      },
    }),
  )
}

for (const mesh of [false, true])
  for (const shape of ['box', 'cylinder']) {
    test(shape + ' leaves and returns to ' + (mesh ? 'mesh' : 'box') + ' within a tick', async (t) => {
      const away = await rotor(mesh, shape, 2, 3)
      t.after(() => away.free())
      away.step()
      assert.deepEqual(away.contacts(), [])
      assert.equal(away.motion('rotor').velocityMmS[0], 0)
      for (const angle of [0.01, 1, 2.5]) {
        const w = await rotor(mesh, shape, angle, 6)
        t.after(() => w.free())
        const initial = w.motion('rotor').centerMm[0]
        w.step()
        const { velocityMmS, centerMm } = w.motion('rotor')
        assert.ok(velocityMmS[0] > 0)
        // No linear motion before impact, then free flight.
        const fraction = 1 - (centerMm[0] - initial) / (0.01 * velocityMmS[0])
        assert.ok(Math.abs(fraction - (2 * angle) / 6) < 1e-5, JSON.stringify({ angle, fraction }))
      }
    })
  }
