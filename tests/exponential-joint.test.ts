import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import trip from '../examples/return-trip.json' with { type: 'json' }
import { evaluate, openPhysics, jointSource, verifyJointSolves, type JointSolve } from '../src/sdk.js'

function fixture(
  options: { payload?: boolean; stop?: boolean; load?: number; cap?: number; damping?: number } = {},
) {
  const { shuttle } = trip.physics.joints
  return evaluate({
    ...trip,
    game: undefined,
    parts: {
      ...trip.parts,
      ...(options.payload && {
        cargo: { shape: 'sphere', material: 'gold', dimensions: [4, 4, 4], position: [-34, 0, 3.5] },
      }),
    },
    physics: {
      ...trip.physics,
      dt: 1 / 120,
      substeps: 1,
      bodies: {
        ...trip.physics.bodies,
        car: { ...trip.physics.bodies.car, restitution: 0, ccd: false },
        ...(options.payload && { cargo: { type: 'dynamic', mass: 2, shape: 'sphere', restitution: 0 } }),
      },
      forces: options.load ? [{ target: 'car', start: 1, end: 1, newtons: [options.load, 0, 0] }] : [],
      joints: {
        shuttle: {
          ...shuttle,
          limits: [-10, options.stop ? 0 : 80],
          motor: {
            ...shuttle.motor,
            damping: options.damping ?? 60,
            maxEffort: options.cap ?? 8000,
            predictTravel: 'exponential',
          },
        },
        ...(options.payload && {
          guide: { type: 'slider', a: 'rail', b: 'cargo', axis: [1, 0, 0], anchorA: [6, 0, 3.5] },
        }),
      },
    },
  })
}

async function capture(options: Parameters<typeof fixture>[0]) {
  const frame = fixture(options)
  const samples: JointSolve[] = []
  const w = await openPhysics(frame, { onJointSolve: (s) => samples.push(s) })
  try {
    w.step()
    assert.equal(samples.length, 1)
    return samples[0]
  } finally {
    w.free()
  }
}

test('an exponential drive transfers momentum to a guided cargo body', async () => {
  const sample = await capture({ payload: true })
  const car = sample.bodies.find((b) => b.name === 'car')!
  const cargo = sample.bodies.find((b) => b.name === 'cargo')!
  const decay = Math.exp(-60 * sample.seconds)
  const speed = (32 * (1 - decay)) / (1 + 2 * decay)
  assert.ok(Math.abs(car.after.velocity[0] - speed) < 1e-9, JSON.stringify(sample))
  assert.ok(Math.abs(cargo.after.velocity[0] - speed) < 1e-9)
  assert.ok(Math.abs(cargo.contactLinear[0] - 2 * speed) < 1e-9)
  assert.ok(Math.abs(car.contactLinear[0] + 2 * speed) < 1e-9)
  await assert.rejects(jointSource([sample], 6), /require joint evidence version 7/)
  if (!process.env.TEST_LEAN) return
  const samples = [
    sample,
    await capture({ stop: true }),
    await capture({ load: -1.2 }),
    await capture({ cap: 300 }),
    await capture({ cap: 1600 }),
    await capture({ damping: 450 }),
  ]
  assert.ok(samples[1].joints[0].limit < 0)
  const result = await verifyJointSolves(samples)
  assert.equal(result.status, 'verified', JSON.stringify(result))
})

test(
  'Lean rejects altered drift and contact momentum in an exponential solve',
  { skip: !process.env.TEST_LEAN },
  async () => {
    const sample = await capture({ payload: true })
    const forged = structuredClone(sample)
    forged.joints.find((j) => j.name === 'shuttle')!.control!.exponential!.drift += 0.01
    const drive = await verifyJointSolves([forged])
    assert.equal(drive.status, 'rejected', JSON.stringify(drive))
    assert.equal(drive.failedCheck, 'jointControl')
    sample.bodies[0].contactLinear[0] += 0.01
    const contact = await verifyJointSolves([sample])
    assert.equal(contact.status, 'rejected', JSON.stringify(contact))
    assert.equal(contact.failedCheck, 'jointBody')
  },
)

test('coupled motor speed converges to the continuous response as substeps increase', async () => {
  const { scene } = fixture({ payload: true })
  const reference = 32 * (1 - Math.exp(-60 / 120 / 3))
  const errors: number[] = []
  for (const substeps of [1, 2, 4, 8]) {
    const w = await openPhysics(evaluate({ ...scene, physics: { ...scene.physics, substeps } }))
    try {
      w.step()
      const v = w.motion('car').velocityMmS[0]
      assert.ok(Math.abs(v - w.motion('cargo').velocityMmS[0]) < 1e-8)
      errors.push(Math.abs(v - reference))
    } finally {
      w.free()
    }
  }
  assert.ok(errors[3] < 0.095)
  assert.ok(errors.every((e, i) => i === 0 || e < errors[i - 1] * 0.55))
})

test('joint evidence rejects exponential intervals outside the series range', async () => {
  const sample = await capture({ damping: 600, cap: 30000 })
  await assert.rejects(jointSource([sample]), /Increase substeps/)
})
