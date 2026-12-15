import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import lift from '../examples/lift-frame.json' with { type: 'json' }

for (const backend of ['native', 'rapier']) {
  test(backend + ' moving frame raises one sphere and passes through the other', async (t) => {
    const w = await openPhysics(evaluate({ ...lift, physics: { ...lift.physics, backend } }))
    t.after(() => w.free())
    let first = 0
    for (let i = 1; i <= 180; i++) {
      w.step()
      for (const pair of w.contacts()) {
        assert.deepEqual(pair, ['lift', 'rider'])
        first ||= i
      }
    }
    assert.ok(Math.abs(first - 67) <= 2, String(first))
    assert.deepEqual(w.motion('center').centerMm, [0, 0, 0])
    const rider = w.motion('rider')
    assert.ok(Math.abs(rider.centerMm[2] - 3.4) < 0.05, JSON.stringify(rider))
    assert.ok(Math.abs(rider.velocityMmS[2] - 6) < 0.05, JSON.stringify(rider))
  })
}

function graze(rotate: boolean, x: number, ccd = true, shape = 'sphere') {
  const { parts, physics } = lift
  const dt = 0.01
  const pose = (sign: number) => (rotate ? [0, sign * 2, 0] : [0, 0, sign * 0.15])
  return simulate(
    evaluate({
      ...lift,
      assets: {
        frame: { positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], indices: [0, 1, 2, 0, 2, 3] },
      },
      parts: {
        lift: { ...parts.lift, position: [0, 0, 0], dimensions: [2, 2, 1] },
        center: { ...parts.center, shape, position: [x, 0, 0] },
      },
      physics: {
        ...physics,
        dt,
        bodies: {
          lift: { ...physics.bodies.lift, friction: 0, restitution: 1 },
          center: { ...physics.bodies.center, shape, friction: 0, restitution: 1, ccd },
        },
      },
      animation: {
        duration: 1,
        tracks: [
          {
            target: 'parts.lift.' + (rotate ? 'rotation' : 'position'),
            keys: [
              { time: 0, value: pose(-1) },
              { time: dt, value: pose(1) },
            ],
          },
        ],
      },
    }),
    1,
    1,
    {
      profile: true,
      impact: true,
      observe: ['center'],
      stop: { kind: 'contact', phase: 'begin', pair: ['center', 'lift'] },
    },
  )
}

for (const rotate of [false, true]) {
  test(
    'native ' +
      (rotate ? 'rotating' : 'translating') +
      ' mesh edge catches a stationary sphere between samples',
    async () => {
      const x = 1.9998
      const hit = await graze(rotate, x)
      assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
      const expected =
        0.5 - (rotate ? Math.acos(x / 2) / ((4 * Math.PI) / 180) : Math.sqrt(1 - (x - 1) ** 2) / 0.3)
      assert.ok(Math.abs(hit.impact!.fraction - expected) < 0.00001, JSON.stringify(hit.impact))
      // Unit restitution doubles the surface velocity projected on the contact normal.
      const nx = rotate ? x / 2 : x - 1
      const approach = Math.sqrt(1 - nx * nx) * (rotate ? (x * 4 * Math.PI) / 180 / 0.01 : 30)
      const [vx, vy, vz] = hit.frames[1].motion!.center.velocityMmS
      assert.ok(Math.abs(vx - 2 * approach * nx) < 1e-5, JSON.stringify([vx, vy, vz]))
      assert.ok(Math.abs(Math.hypot(vx, vy, vz) - 2 * approach) < 1e-5)
      assert.equal((await graze(rotate, x, false)).breakpoint, null)
      assert.equal((await graze(rotate, 2.0002)).breakpoint, null)
    },
  )
}

for (const shape of ['box', 'cylinder']) {
  test('rotating panel reaches the near face of a ' + shape + ' during a tick', async () => {
    const x = 1.9998
    const hit = await graze(true, x, true, shape)
    const expected = 0.5 - Math.acos(x - 1) / ((4 * Math.PI) / 180)
    assert.equal(hit.profile!.diagnostics![shape === 'box' ? 'boxSplits' : 'cylinderSplits'], 1)
    assert.ok(Math.abs(hit.impact!.fraction - expected) < 0.00001)
    assert.ok(hit.frames[1].motion!.center.velocityMmS[0] > 0)
    assert.equal((await graze(true, 2.0002, true, shape)).breakpoint, null)
  })
}
