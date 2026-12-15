import './isolated.js'
import { verifyOfflineWin } from './offline-win.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, compareGame, openPhysics } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { gameComparison } from '../src/game/compare.js'
import rotor from '../examples/weighted-rotor.json' with { type: 'json' }
import example from '../examples/requests/weighted-rotor.json' with { type: 'json' }
import dial from '../examples/dial-catch.json' with { type: 'json' }
import trip from '../examples/return-trip.json' with { type: 'json' }

const request = gameComparison.parse(example)
const freeHinge = request.freeHinge!
const { physics } = rotor
const { joints } = physics
function near(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-9, a + ' vs ' + b)
}

test('two counterweights change polar inertia, and an action brakes a rotated member', async () => {
  const frame = evaluate(rotor)
  const r = await compareGame(frame, request)
  for (const ref of [r.freeHinge!.original, r.freeHinge!.against]) {
    near(ref.inertiaKgMm2, (1.5 * (900 + 16)) / 12 + 2 * (6 + 144))
    const assembly = ref.assembly!
    assert.deepEqual(assembly.links, ['greenMount', 'redMount'])
    assert.equal(assembly.massKg, 3.5)
    assert.ok(assembly.peakGapMm!.value < 0.001)
    assert.ok(assembly.peakRotationRad!.value < 0.001)
    assert.deepEqual(assembly.excludedJoints, [])
    assert.equal(ref.expectedTick, 130)
    assert.equal(ref.actualTick, 130)
    near(ref.final!.expected.speedRadS, (2 * 130) / 120 - (240 * 0.5) / 414.5)
  }
  assert.equal(r.original.status, 'won')
  assert.equal(r.against.status, 'won')
  const retuned = await compareGame(frame, {
    ...request,
    against: { predictTravel: { spindle: 'exponential' } },
  })
  assert.ok(
    retuned.freeHinge!.against.peakAngleRad!.absoluteError <
      retuned.freeHinge!.original.peakAngleRad!.absoluteError / 10,
  )
})

test('a fixed cycle counts each weight once and cancels gravity on opposite arms', async () => {
  const frame = evaluate({
    ...rotor,
    physics: {
      ...physics,
      gravity: [0, -10, 0],
      joints: { ...joints, brace: { type: 'fixed', a: 'west', b: 'east' } },
      impulses: [{ step: 1, target: 'west', vector: [0, -1, 0] }],
    },
  })
  const r = (await simulate(frame, 60, 60, { freeHinge })).freeHinge!
  assert.equal(r.assembly!.links.length, 3)
  assert.equal(r.assembly!.bodies.length, 3)
  assert.equal(r.impulseTicks, 1)
  near(r.inertiaKgMm2, 414.5)
  near(r.final!.expected.speedRadS, 1 + 12 / 414.5)
  near(r.final!.expected.angleRad, 0.25 + 6 / 414.5)
})

test('slider sums chain masses and projects a local force on the last link', async () => {
  const { parts, physics } = trip
  const { shuttle } = physics.joints
  const frame = evaluate({
    ...trip,
    game: undefined,
    parts: {
      ...parts,
      box: { ...parts.car, position: [-40, 0, 10] },
      payload: { ...parts.car, position: [-40, 0, 16], rotation: [0, 0, 90] },
    },
    physics: {
      ...physics,
      bodies: {
        ...physics.bodies,
        box: physics.bodies.car,
        payload: { ...physics.bodies.car, mass: 2 },
      },
      joints: {
        shuttle: { ...shuttle, motor: { ...shuttle.motor, maxEffort: 80 } },
        base: { type: 'fixed', a: 'box', b: 'car' },
        top: { type: 'fixed', a: 'box', b: 'payload' },
      },
      forces: [{ target: 'payload', newtons: [0, 0.04, 0], space: 'local', start: 1, end: 60 }],
      impulses: [{ target: 'box', vector: [8, 0, 0], step: 61 }],
    },
  })
  const freeSlider = {
    joint: 'shuttle',
    at: 1,
    direction: 'rising',
    loads: 'scheduled',
    attachments: 'fixed',
  } as const
  const ref = (await simulate(frame, 120, 120, { freeSlider })).freeSlider!
  assert.equal(ref.assembly!.massKg, 4)
  assert.deepEqual(ref.assembly!.bodies, ['car', 'box', 'payload'])
  near(ref.final!.expected.speedMmS, 17)
  near(ref.final!.expected.travelMm, 1.25 + 3.5 + 2.5)
  assert.equal(ref.loadChanges, 2)
  assert.equal(ref.impulseTicks, 1)
})

test('other joints stay visible and the default keeps the original isolated reference', async () => {
  const ref = (await simulate(evaluate(dial), 2, 2, { freeHinge: { ...freeHinge, joint: 'sweep' } }))
    .freeHinge!
  assert.deepEqual(ref.assembly!.excludedJoints, ['slide'])
  const isolated = (
    await simulate(evaluate(rotor), 2, 2, { freeHinge: { ...freeHinge, attachments: undefined } })
  ).freeHinge!
  assert.equal(isolated.assembly, undefined)
  near(isolated.inertiaKgMm2, 114.5)
})

test('reject grounded links and links disabled during replay', async () => {
  const anchored = evaluate({
    ...rotor,
    physics: { ...physics, joints: { ...joints, lock: { type: 'fixed', a: 'shaft', b: 'east' } } },
  })
  await assert.rejects(simulate(anchored, 1, 1, { freeHinge }), /dynamic body: shaft/)
  const frame = evaluate({
    ...rotor,
    game: {
      ...rotor.game,
      rules: [{ on: { type: 'action' }, actions: [{ type: 'enable', target: 'east', value: false }] }],
    },
  })
  await assert.rejects(compareGame(frame, request), /Inactive fixed attachment redMount at tick 31/)
})

test('missing the brake loses on both backends', async () => {
  const result = await compareGame(evaluate(rotor), { ...request, inputs: [{ x: 0, y: 0, ticks: 180 }] })
  assert.equal(result.original.status, 'lost')
  assert.equal(result.against.status, 'lost')
  assert.ok(result.freeHinge!.original.actualTick! < 128)
})

test('weighted rotor wins offline', { skip: !process.env.TEST_CHROME }, async (t) =>
  verifyOfflineWin(t, evaluate(rotor), { inputs: request.inputs }),
)

test('reversing torque and mount order retains the coupled speed response', async () => {
  const { spindle, redMount, greenMount } = joints
  const frame = evaluate({
    ...rotor,
    physics: {
      ...physics,
      joints: {
        greenMount,
        redMount,
        spindle: { ...spindle, motor: { ...spindle.motor, velocity: -12 } },
      },
    },
  })
  const ref = (
    await simulate(frame, 120, 120, {
      freeHinge: { ...freeHinge, direction: 'falling', at: -1 },
    })
  ).freeHinge!
  near(ref.final!.expected.speedRadS, -2)
  assert.ok(ref.peakSpeedRadS!.absoluteError < 1e-5)
})

test('idle travel stops preserve coupled motion and engaged stops arrest the assembly', async () => {
  for (const [sign, mass] of [
    [1, 1],
    [-1, 5],
    [1, 20],
  ]) {
    async function run(range?: number) {
      const model = structuredClone(rotor)
      const { bodies, joints } = model.physics
      bodies.east.mass = bodies.west.mass = mass
      const motor = joints.spindle.motor
      motor.velocity *= sign
      motor.maxEffort = 2 * (114.5 + 300 * mass)
      if (range) Object.assign(joints.spindle, { limits: [-range, range] })
      const result = await simulate(evaluate(model), 120, 10)
      return result.frames.map((f) => f.joints!.spindle)
    }
    const free = await run()
    const idle = await run(2)
    assert.deepEqual(idle, free)
    assert.ok(Math.abs(idle.at(-1)!.speedRadS! - sign * 2) < 2e-9)
    const constrained = await run(0.4)
    for (const sample of constrained) {
      assert.ok(Math.abs(sample.angleRad!) <= 0.4 + 1e-9)
      if (Math.abs(sample.angleRad!) < 0.4 - 1e-9) continue
      near(sample.angleRad!, sign * 0.4)
      near(sample.speedRadS!, 0)
    }
    near(constrained.at(-1)!.angleRad!, sign * 0.4)
  }
})

test('a loaded slider holds without motor work and retraces its travel after reversal', async (t) => {
  const { parts, physics } = trip
  const frame = evaluate({
    ...trip,
    game: undefined,
    parts: { ...parts, box: { ...parts.car, position: [-40, 0, 10] } },
    physics: {
      ...physics,
      backend: 'native',
      bodies: { ...physics.bodies, box: { ...physics.bodies.car, mass: 2 } },
      joints: {
        shuttle: { ...physics.joints.shuttle, limits: [0, 5] },
        link: { type: 'fixed', a: 'car', b: 'box' },
      },
    },
  })
  const world = await openPhysics(frame, { energy: true })
  t.after(() => world.free())
  function traverse() {
    const trace = []
    for (let tick = 1; tick <= 60; tick++) {
      world.step()
      const { shuttle, link } = world.jointState()
      near(link.gapMm, 0)
      trace.push({
        travel: shuttle.travelMm!,
        speed: shuttle.speedMmS!,
        work: world.energy()!.motorWorkJ,
      })
    }
    return trace
  }
  const out = traverse()
  near(out[29].travel, 5)
  assert.ok(out[29].work > 0)
  assert.equal(out[59].work, out[29].work)
  world.setMotorTarget('shuttle', -32)
  const back = traverse()
  assert.ok(back[0].speed < 0)
  for (const [tick, state] of back.entries()) {
    near(state.travel, 5 - out[tick].travel)
    near(state.speed, -out[tick].speed)
  }
  assert.equal(back[59].work, back[29].work)
})

test('an unpowered arm carrying an eccentric payload coasts through a full second', async (t) => {
  const { parts } = rotor
  const { beam, shaft, east } = physics.bodies
  const frame = evaluate({
    ...rotor,
    game: undefined,
    parts: {
      shaft: parts.shaft,
      beam: parts.beam,
      east: { ...parts.east, position: [8, 4, 3] },
    },
    physics: {
      ...physics,
      bodies: {
        shaft,
        beam: { ...beam, angularVelocity: [0, 0, 3] },
        // v = omega cross r. No initial joint impulse is needed.
        east: { ...east, mass: 12, velocity: [-12, 24, 0], angularVelocity: [0, 0, 3] },
      },
      joints: { spindle: { ...joints.spindle, motor: undefined }, redMount: joints.redMount },
    },
  })
  const world = await openPhysics(frame)
  t.after(() => world.free())
  for (let tick = 1; tick <= 120; tick++) {
    world.step()
    const { spindle, redMount } = world.jointState()
    assert.ok(Math.abs(spindle.speedRadS! - 3) < 2e-6)
    assert.ok(Math.abs(spindle.angleRad! - 3 * tick * world.dt) < 2e-5)
    assert.ok(redMount.gapMm < 1e-8)
  }
})
