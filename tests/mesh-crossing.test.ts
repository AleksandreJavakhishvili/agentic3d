import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../src/sdk.js'
import room from '../examples/physics.json' with { type: 'json' }

async function drop(
  x: number,
  y: number,
  ccd = true,
  gravity = 0,
  start = 0.15,
  speed = -30,
  rotated = false,
) {
  const orient = (x: number, y: number, z: number) => (rotated ? [z, y, -x] : [x, y, z])
  const contact = { friction: 0, restitution: 1 }
  const world = await openPhysics(
    evaluate({
      ...room,
      assets: {
        panel: { positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], indices: [0, 1, 2, 0, 2, 3] },
      },
      parts: {
        panel: {
          shape: 'mesh',
          asset: 'panel',
          material: 'rim',
          dimensions: [2, 2, 1],
          position: [0, 0, 0],
          rotation: [0, rotated ? 90 : 0, 0],
        },
        ball: {
          shape: 'sphere',
          material: 'brass',
          dimensions: [2, 2, 2],
          position: orient(x, y, start),
        },
      },
      physics: {
        backend: 'native',
        dt: 0.01,
        gravity: orient(0, 0, gravity),
        bodies: {
          panel: { type: 'fixed', shape: 'box', contactSurface: 'mesh', ...contact },
          ball: { type: 'dynamic', shape: 'sphere', velocity: orient(0, 0, speed), ccd, ...contact },
        },
      },
    }),
  )
  try {
    world.step()
    return world.motion('ball').velocityMmS
  } finally {
    world.free()
  }
}
for (const [feature, dx, dy] of [
  ['edge', 0.999, 0],
  ['vertex', 0.5994, 0.7992],
] as const)
  test('native sphere grazes a mesh ' + feature + ' between separated endpoints', async () => {
    const x = 1 + dx,
      y = dy ? 1 + dy : 0
    assert.deepEqual(await drop(x, y, false), [0, 0, -30])
    const z = Math.sqrt(1 - dx * dx - dy * dy)
    const expected = [60 * z * dx, 60 * z * dy, -30 + 60 * z * z]
    const v = await drop(x, y)
    assert.ok(Math.hypot(...v.map((s, i) => s - expected[i])) < 1e-6, JSON.stringify(v))
    assert.deepEqual(await drop(x + 0.01, y), [0, 0, -30])
  })

test('native accelerated sphere returns above a mesh face within the same tick', async () => {
  // z(t) = 1.02 - 10t + 1000t². At z=1 the incident speed is sqrt(20).
  const v = await drop(0.25, 0, true, 2000, 1.02, -10)
  // The native resting cutoff suppresses restitution below 2*g*impactTime.
  assert.ok(Math.abs(v[2] - (10 + Math.sqrt(20))) < 1e-6, JSON.stringify(v))
  // Earlier impact at a higher speed clears that cutoff and reflects fully.
  const fast = await drop(0.25, 0, true, 2000, 1.005, -10)
  assert.ok(Math.abs(fast[2] - (10 + 2 * Math.sqrt(80))) < 1e-6, JSON.stringify(fast))
  assert.deepEqual(await drop(0.25, 0, true, 2000, 1.026, -10), [0, 0, 10])
})

test('mesh sweep rotates into panel space and rejects the extended plane', async () => {
  const v = await drop(0, 0, true, 2000, 1.005, -10, true)
  assert.ok(Math.abs(v[0] - (10 + 2 * Math.sqrt(80))) < 1e-6)
  // The projected center crosses the infinite offset plane outside the panel.
  const miss = await drop(1.25, 0, true, 2000, 1.005, -10, true)
  assert.ok(Math.hypot(miss[0] - 10, miss[1], miss[2]) < 1e-6)
})
