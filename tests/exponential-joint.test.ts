import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import guided from '../examples/guided-payload.json' with { type: 'json' }
import trip from '../examples/return-trip.json' with { type: 'json' }
import { evaluate, openPhysics, jointSource, verifyJointSolves, type JointSolve } from '../src/sdk.js'

function fixture(
  options: {
    gap?: number
    incoming?: number
    mass?: number
    sustained?: boolean
    payload?: boolean
    stop?: boolean
    load?: number
    cap?: number
    damping?: number
  } = {},
) {
  const { physics, parts } = structuredClone(guided)
  const { shuttle, guide } = physics.joints
  const { car, rail, cargo } = physics.bodies
  parts.cargo.position[0] += options.gap ?? 0
  return evaluate({
    ...guided,
    parts,
    physics: {
      ...physics,
      bodies: {
        car,
        rail,
        ...(options.payload && {
          cargo: {
            ...cargo,
            mass: options.mass ?? cargo.mass,
            velocity: [-(options.incoming ?? 0), 0, 0],
          },
        }),
      },
      forces: options.load ? [{ target: 'car', start: 1, end: 1, newtons: [options.load, 0, 0] }] : [],
      joints: {
        shuttle: {
          ...shuttle,
          limits: [-10, options.stop ? 0 : 80],
          motor: {
            ...shuttle.motor,
            damping: options.damping ?? shuttle.motor.damping,
            maxEffort: options.cap ?? shuttle.motor.maxEffort,
            predictTravel: options.sustained ? shuttle.motor.predictTravel : 'exponential',
          },
        },
        ...(options.payload && { guide }),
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

for (const sustained of [false, true])
  test('coupled motor speed converges with refinement (sustained ' + sustained + ')', async () => {
    const { scene } = fixture({ payload: true, sustained })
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
    assert.ok(errors[3] < (sustained ? 0.00033 : 0.095))
    assert.ok(errors.every((e, i) => i === 0 || e < errors[i - 1] * (sustained ? 0.26 : 0.55)))
  })

test('joint evidence rejects exponential intervals outside the series range', async () => {
  const sample = await capture({ damping: 600, cap: 30000 })
  await assert.rejects(jointSource([sample]), /Increase substeps/)
})

test('sustained drive resolves the payload reaction over the whole step', async () => {
  const sample = await capture({ payload: true, sustained: true })
  const car = sample.bodies.find((b) => b.name === 'car')!
  const cargo = sample.bodies.find((b) => b.name === 'cargo')!
  const z = 60 * sample.seconds
  const response = -Math.expm1(-z)
  const expected = (32 * response) / (1 + (2 * response) / z)
  const actual = car.after.velocity[0]
  assert.ok(Math.abs(actual - expected) < 1e-9, JSON.stringify(sample))
  assert.ok(Math.abs(actual - cargo.after.velocity[0]) < 1e-9)
  const proposal = sample.joints.find((j) => j.name === 'shuttle')!.control!.exponential!
  assert.ok(Math.abs(proposal.load * sample.seconds - car.contactLinear[0]) < 1e-9)
  if (process.env.TEST_LEAN) {
    const result = await verifyJointSolves([sample])
    assert.equal(result.status, 'verified', JSON.stringify(result))
  }
})

test('new contact and impacts keep the original impulse timing', async () => {
  for (const options of [{ gap: 0.02 }, { incoming: 4 }]) {
    const ordinary = await capture({ ...options, payload: true })
    assert.ok(ordinary.bodies.some((b) => Math.abs(b.contactLinear[0]) > 0.1))
    assert.deepEqual(await capture({ ...options, payload: true, sustained: true }), ordinary)
  }
})

test('sustained contact combines applied forces and reactions across mass ratios', async () => {
  for (const mass of [0.25, 1, 4]) {
    for (const load of [-0.6, 0.9]) {
      const sample = await capture({ payload: true, sustained: true, mass, load })
      const speed = sample.bodies.find((b) => b.name === 'car')!.after.velocity[0]
      const terminal = 32 + (load * 1000) / 60
      const response = -Math.expm1(-60 * sample.seconds)
      const expected = (terminal * response) / (1 + (mass * response) / (60 * sample.seconds))
      assert.ok(Math.abs(speed - expected) < 1e-9, JSON.stringify({ mass, load, speed, expected }))
    }
  }
})

test('a hinge distributes the angular impulse at a resting contact', async () => {
  const frame = evaluate({
    ...trip,
    game: undefined,
    parts: {
      ...trip.parts,
      car: { ...trip.parts.car, dimensions: [12, 2, 2] },
      cargo: { shape: 'sphere', material: 'gold', dimensions: [4, 4, 4], position: [-35, 3, 3.5] },
    },
    physics: {
      ...trip.physics,
      substeps: 1,
      bodies: {
        ...trip.physics.bodies,
        cargo: { type: 'dynamic', shape: 'sphere', mass: 0.5, friction: 0 },
      },
      joints: {
        pivot: {
          type: 'hinge',
          a: 'rail',
          b: 'car',
          axis: [0, 0, 1],
          anchorA: [0, 0, 3.5],
          motor: { velocity: 1, damping: 60, maxEffort: 8000, predictTravel: 'sustained' },
        },
      },
    },
  })
  const samples: JointSolve[] = []
  const w = await openPhysics(frame, { onJointSolve: (s) => samples.push(s) })
  try {
    w.step()
    const sample = samples[0]
    const load = sample.joints[0].control!.exponential!.load
    const impulse = sample.bodies.find((b) => b.name === 'car')!.contactAngular[2]
    const inertia = (12 ** 2 + 2 ** 2) / 12
    assert.ok(impulse < 0)
    assert.ok(Math.abs(load * sample.seconds * inertia - impulse) < 1e-9)
    if (process.env.TEST_LEAN) {
      const result = await verifyJointSolves(samples)
      assert.equal(result.status, 'verified', JSON.stringify(result))
    }
  } finally {
    w.free()
  }
})

test('reversing a sustained motor releases the payload without pulling it back', async () => {
  const errors: { speed: number; travel: number }[] = []
  for (const sustained of [false, true]) {
    const w = await openPhysics(fixture({ payload: true, sustained }))
    try {
      let speed = 0,
        travel = 0
      for (let tick = 1; tick <= 60; tick++) {
        w.step()
        const t = tick * w.dt
        const v = 32 * (1 - Math.exp(-20 * t))
        speed = Math.max(speed, Math.abs(w.motion('cargo').velocityMmS[0] - v))
        travel = Math.max(travel, Math.abs(w.jointState().shuttle.travelMm! - (32 * t - v / 20)))
      }
      errors.push({ speed, travel })
      const released = w.motion('cargo').velocityMmS[0]
      w.setMotorTarget('shuttle', -32)
      for (let i = 0; i < 5; i++) w.step()
      assert.ok(w.motion('car').velocityMmS[0] < 0)
      assert.ok(Math.abs(w.motion('cargo').velocityMmS[0] - released) < 1e-9)
    } finally {
      w.free()
    }
  }
  assert.ok(errors[1].speed < 0.055 && errors[1].speed < errors[0].speed / 30)
  assert.ok(errors[1].travel < 0.021 && errors[1].travel < errors[0].travel / 9)
})
