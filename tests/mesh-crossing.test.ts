import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import room from '../examples/physics.json' with { type: 'json' }

const defaults = {
  ccd: true,
  gravity: 0,
  start: 0.15,
  speed: -30,
  rotated: false,
  shape: 'sphere',
  lateral: 0,
}
const turnaround = { gravity: 2000, start: 1.005, speed: -10 }

function fixture(x: number, y: number, options: Partial<typeof defaults> = {}) {
  const { ccd, gravity, start, speed, rotated, shape, lateral } = { ...defaults, ...options }
  const orient = (x: number, y: number, z: number) => (rotated ? [z, y, -x] : [x, y, z])
  const contact = { friction: 0, restitution: 1 }
  return evaluate({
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
        shape,
        rotation: [0, rotated ? 90 : 0, 0],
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
        ball: { type: 'dynamic', shape, velocity: orient(lateral, 0, speed), ccd, ...contact },
      },
    },
  })
}
async function drop(...args: Parameters<typeof fixture>) {
  const world = await openPhysics(fixture(...args))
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
    assert.deepEqual(await drop(x, y, { ccd: false }), [0, 0, -30])
    const z = Math.sqrt(1 - dx * dx - dy * dy)
    const expected = [60 * z * dx, 60 * z * dy, -30 + 60 * z * z]
    const v = await drop(x, y)
    assert.ok(Math.hypot(...v.map((s, i) => s - expected[i])) < 1e-6, JSON.stringify(v))
    assert.deepEqual(await drop(x + 0.01, y), [0, 0, -30])
  })

test('native accelerated sphere returns above a mesh face within the same tick', async () => {
  // z(t) = 1.02 - 10t + 1000t². At z=1 the incident speed is sqrt(20).
  const v = await drop(0.25, 0, { ...turnaround, start: 1.02 })
  // The native resting cutoff suppresses restitution below 2*g*impactTime.
  assert.ok(Math.abs(v[2] - (10 + Math.sqrt(20))) < 1e-6, JSON.stringify(v))
  // Earlier impact at a higher speed clears that cutoff and reflects fully.
  const fast = await drop(0.25, 0, { ...turnaround, start: 1.005 })
  assert.ok(Math.abs(fast[2] - (10 + 2 * Math.sqrt(80))) < 1e-6, JSON.stringify(fast))
  assert.deepEqual(await drop(0.25, 0, { ...turnaround, start: 1.026 }), [0, 0, 10])
})

test('mesh sweep rotates into panel space and rejects the extended plane', async () => {
  const v = await drop(0, 0, { ...turnaround, rotated: true })
  assert.ok(Math.abs(v[0] - (10 + 2 * Math.sqrt(80))) < 1e-6)
  // The projected center crosses the infinite offset plane outside the panel.
  const miss = await drop(1.25, 0, { ...turnaround, rotated: true })
  assert.ok(Math.hypot(miss[0] - 10, miss[1], miss[2]) < 1e-6)
})

for (const shape of ['box', 'cylinder']) {
  test('native ' + shape + ' crosses a finite mesh edge between samples', async () => {
    // The bottom crosses the plane at t=0.004 and the footprint clears x=1 at t=0.006.
    const crossing = { shape, start: 1.08, speed: -20, lateral: 20 }
    const run = (x: number, ccd: boolean) => drop(x, 0, { ...crossing, ccd })
    assert.deepEqual(await run(1.88, false), [20, 0, -20])
    const hit = await run(1.88, true)
    assert.ok(hit[2] > -19, JSON.stringify(hit))
    assert.deepEqual(await run(1.94, true), [20, 0, -20])
    const probe = await simulate(fixture(1.88, 0, crossing), 1, 1, {
      profile: true,
      impact: true,
      observe: ['ball'],
      stop: { kind: 'contact', phase: 'begin', pair: ['panel', 'ball'] },
    })
    assert.equal(probe.profile!.diagnostics![shape === 'box' ? 'boxSplits' : 'cylinderSplits'], 1)
    assert.ok(Math.abs(probe.impact!.seconds - 0.004) < 1e-8)
    assert.deepEqual(probe.frames[1].motion!.ball.velocityMmS, hit)
  })
  test('native ' + shape + ' rebounds on a rotated panel under acceleration', async () => {
    const v = await drop(0, 0, { ...turnaround, rotated: true, shape })
    assert.ok(Math.abs(v[0] - (10 + 2 * Math.sqrt(80))) < 0.01, JSON.stringify(v))
  })
}

test('mesh corner falls outside the cylinder footprint but inside the box', async () => {
  const atCorner = (shape: string) => drop(1.8, 1.8, { ...turnaround, shape })
  assert.deepEqual(await atCorner('cylinder'), [0, 0, 10])
  assert.ok((await atCorner('box'))[2] > 10)
})
