import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio, refinePhysics } from '../src/sdk.js'
import trip from '../examples/return-trip.json' with { type: 'json' }
import recording from '../examples/replays/return-trip.json' with { type: 'json' }
import dial from '../examples/dial-catch.json' with { type: 'json' }
import { verifyOfflineWin } from './offline-win.js'

function slider(motorStepLimit?: number, overrides: object = {}) {
  return evaluate({
    ...trip,
    physics: { ...trip.physics, dt: 1 / 30, substeps: 1, motorStepLimit, ...overrides },
  })
}

test('native velocity motor converges to unloaded exponential response at the same game rate', async (t) => {
  const peaks = []
  for (const limit of [undefined, 0.2, 0.1, 0.05]) {
    const w = await openPhysics(slider(limit))
    t.after(() => w.free())
    let peak = 0
    for (let i = 1; i <= 7; i++) {
      w.step()
      const seconds = i / 30
      // v' = 60(32 - v), x(0) = v(0) = 0.
      const expected = 32 * (seconds + Math.expm1(-60 * seconds) / 60)
      peak = Math.max(peak, Math.abs(w.jointState().shuttle.travelMm! - expected))
    }
    peaks.push(peak)
    if (limit) assert.equal(w.diagnostics()!.substeps, (7 * 2) / limit)
    else assert.equal(w.diagnostics()!.motorExtraSteps, undefined)
  }
  assert.ok(peaks[0] > 0.8 && peaks[1] < 0.11 && peaks[2] < 0.054 && peaks[3] < 0.027)
  const watch = {
    joint: 'shuttle',
    metric: 'travelMm',
    at: 6,
    direction: 'rising',
    sampling: 'solver',
  } as const
  const result = await refinePhysics(slider(0.1), 10, [watch])
  const timing = result.jointResults![0].firstTiming!
  assert.equal(timing.windows.length, 4)
  assert.equal(timing.minSpreadSeconds, 0)
  assert.ok(Math.abs(timing.maxSpreadSeconds - 0.0025) < 1e-12)
})

test('position hinge uses stiffness even with low damping and pauses refinement while disabled', async (t) => {
  const { hub, hand } = dial.physics.bodies
  const frame = evaluate({
    ...dial,
    game: undefined,
    parts: { ...dial.parts, hand: { ...dial.parts.hand, position: dial.parts.hub.position } },
    physics: {
      backend: 'native',
      dt: 1 / 30,
      gravity: [0, 0, 0],
      motorStepLimit: 0.025,
      bodies: { hub, hand: { ...hand, ccd: false } },
      joints: {
        shaft: {
          type: 'hinge',
          axis: [0, 0, 1],
          a: 'hub',
          b: 'hand',
          motor: { position: 1, stiffness: 3600, damping: 0.001, maxEffort: 1e9 },
        },
      },
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  w.enable('hand', false)
  w.step()
  assert.equal(w.diagnostics()!.substeps, 1)
  w.enable('hand', true)
  w.step()
  assert.equal(w.diagnostics()!.motorExtraSteps, 79)
  assert.equal(w.diagnostics()!.substeps, 81)
  const angle = w.jointState().shaft.angleRad!
  assert.ok(Math.abs(angle - (1 - Math.cos(2))) < 0.04, String(angle))
})

test('refinement preserves motor effort budget over the original tick', async (t) => {
  const joint = trip.physics.joints.shuttle
  const frame = slider(0.1, {
    joints: { shuttle: { ...joint, motor: { ...joint.motor, maxEffort: 30 } } },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  w.step()
  assert.ok(Math.abs(w.jointState().shuttle.speedMmS! - 1) < 1e-9)
  w.setMotorTarget('shuttle', -32)
  w.step()
  assert.ok(Math.abs(w.jointState().shuttle.speedMmS!) < 1e-9)
})

test('motor sampling validates backend, motor presence and solver budget', async (t) => {
  assert.throws(() => slider(0.1, { backend: 'rapier' }), /requires native/)
  assert.throws(() => slider(0.1, { joints: undefined }), /requires a motorized joint/)
  assert.throws(() => slider(0))
  const w = await openPhysics(slider(0.001))
  t.after(() => w.free())
  assert.throws(() => w.step(), /512 subdivisions/)
})

test('joint evidence replays every extra motor solve in authored time', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: 1,
    scene: slider(0.5, { substeps: 2 }).scene,
    label: 'Motor evidence',
  })
  const { jointCertificate: proof } = await studio.call('simulate', {
    revision,
    steps: 1,
    jointCertificate: { tick: 1 },
  })
  assert.ok(proof)
  const { packetId, sha256 } = proof
  const result = await studio.call('verify_joints', { packetId, sha256, check: !!process.env.TEST_LEAN })
  assert.equal(result.sceneReplayed, true)
  assert.equal(result.solves, 4)
  assert.equal(result.status, process.env.TEST_LEAN ? 'verified' : 'unchecked')
})

test(
  'offline game uses the refined native motor clock',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    await verifyOfflineWin(t, slider(0.1, { dt: 1 / 120, substeps: 2 }), recording)
  },
)
