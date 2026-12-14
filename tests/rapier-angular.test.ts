import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics, type ImpactEvent } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { verifyOfflineWin } from './offline-win.js'
import template from '../examples/glancing.json' with { type: 'json' }

function near(value: number, expected: number, tolerance = 0.01) {
  assert.ok(Math.abs(value - expected) < tolerance, value + ' vs ' + expected)
}
function rotor(speed: number, motor = false, substeps = 8) {
  const { left, right } = template.parts
  return evaluate({
    ...template,
    parts: { left: { ...left, position: [0, 0, 0] }, right },
    physics: {
      backend: 'rapier',
      dt: 1 / 30,
      substeps,
      gravity: [0, 0, 0],
      bodies: {
        ...template.physics.bodies,
        left: {
          ...template.physics.bodies.left,
          velocity: [0, 0, 0],
          angularVelocity: [0, 0, speed],
          ccd: false,
        },
      },
      joints: {
        shaft: {
          type: 'hinge',
          axis: [0, 0, 1],
          a: 'right',
          b: 'left',
          ...(motor ? { motor: { velocity: 0, damping: 1e6, maxEffort: 1e12 } } : {}),
        },
      },
    },
  })
}

test('Rapier preserves axial momentum and phase on a fast hinge within the authored clock', async () => {
  const frame = rotor(440)
  const result = await simulate(frame, 1, 1, { profile: true })
  const joint = result.frames[1].joints!.shaft
  near(joint.speedRadS!, 440)
  near(joint.angleRad!, 440 / 30 - 4 * Math.PI)
  assert.equal(result.dt, 1 / 30)
  assert.deepEqual(result.profile!.angular, { extraSteps: 16, splitIntervals: 8, maxDivisions: 3 })
  assert.deepEqual(result.frames, (await simulate(frame, 1, 1)).frames)
})
test('a fast motor command from rest is resolved on its first interval', async (t) => {
  const world = await openPhysics(rotor(0, true))
  t.after(() => world.free())
  world.step()
  assert.equal(world.angularProfile!().extraSteps, 0)
  world.setMotorTarget('shaft', 440)
  world.step()
  near(world.jointState().shaft.angleRad!, 440 / 30 - 4 * Math.PI)
  near(world.jointState().shaft.speedRadS!, 440)
  world.setMotorTarget('shaft', 0)
  world.step()
  near(world.jointState().shaft.speedRadS!, 0)
  const prior = world.angularProfile!()
  world.step()
  assert.deepEqual(world.angularProfile!(), prior)
})
test('high spin keeps transient contacts and impact timestamps on the configured clock', async (t) => {
  const { left, right } = template.parts
  const frame = evaluate({
    ...template,
    parts: { left: { ...left, position: [0, 0, 0] }, right: { ...right, position: [2.04, 0, 0] } },
    physics: {
      ...template.physics,
      backend: 'rapier',
      substeps: 2,
      dt: 1 / 60,
      bodies: {
        ...template.physics.bodies,
        left: { ...template.physics.bodies.left, angularVelocity: [0, 0, 440] },
      },
    },
  })
  const events: ImpactEvent[] = []
  const w = await openPhysics(frame, { onImpact: (e) => events.push(e) })
  const plain = await openPhysics(frame)
  t.after(() => {
    w.free()
    plain.free()
  })
  for (let tick = 1; tick <= 2; tick++) {
    if (tick === 2) {
      w.reset('left')
      plain.reset('left')
    }
    w.step()
    plain.step()
    assert.deepEqual(w.motion('left'), plain.motion('left'))
    assert.deepEqual(w.contacts(), [['left', 'right']])
    assert.deepEqual(w.contacts(), plain.contacts())
    assert.ok(w.motion('left').centerMm[0] < -0.1)
    near(w.motion('left').velocityMmS[0], -36)
    const event = events[tick - 1]
    assert.equal(event.tick, tick)
    assert.equal(event.substep, 1)
    assert.equal(event.subdivision, 2)
    near(event.fraction, 0.2, 1e-9)
    near(event.seconds, (tick - 1 + event.fraction) / 60, 1e-9)
    near(event.normalImpulseKgMmS, 72)
  }
  assert.equal(events.length, 2)
  w.step()
  assert.deepEqual(w.contacts(), [])
})
test('a torque couple accelerates a resting sphere through the speed limit and clears after one tick', async (t) => {
  const frame = evaluate({
    ...template,
    physics: {
      ...template.physics,
      backend: 'rapier',
      bodies: { left: { ...template.physics.bodies.left, velocity: [0, 0, 0] } },
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  for (const sign of [-1, 1])
    w.force({ target: 'left', at: { local: [sign, 0, 0] }, newtons: [0, sign * 10.56, 0], ticks: 1 })
  // I=2mr²/5=0.4 kg mm². Two opposing 10.56 N forces at 1 mm for 1/120 s.
  for (let tick = 1; tick <= 2; tick++) {
    w.step()
    near(w.motion('left').spinRadS[2], 440)
    assert.deepEqual(w.motion('left').velocityMmS, [0, 0, 0])
  }
})
test('high angular motion is bounded before simulation', async (t) => {
  const w = await openPhysics(rotor(1e6))
  t.after(() => w.free())
  assert.throws(() => w.step(), /512 subdivisions/)
})

test('moving supports advance over each interval and keep the commanded speed', async (t) => {
  const frame = evaluate({
    ...template,
    parts: { ...template.parts, right: { ...template.parts.right, position: [10, 0, 0] } },
    physics: {
      ...template.physics,
      backend: 'rapier',
      bodies: {
        left: { ...template.physics.bodies.left, velocity: [0, 0, 0], angularVelocity: [0, 0, 440] },
        right: { shape: 'sphere', type: 'kinematic' },
      },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.right.position',
          keys: [
            { time: 0, value: [10, 0, 0] },
            { time: 1, value: [130, 0, 0] },
          ],
        },
      ],
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  for (let tick = 1; tick <= 3; tick++) {
    w.step()
    const m = w.motion('right')
    near(m.centerMm[0], 10 + tick)
    near(m.velocityMmS[0], 120)
  }
})

test(
  'a packaged Rapier game can score a fast hinge crossing on the first tick',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { scene } = rotor(440)
    const frame = evaluate({
      ...scene,
      physics: { ...scene.physics, dt: 1 / 240, substeps: 1 },
      game: {
        mode: 'sandbox',
        player: 'left',
        instructions: 'Spin past the mark.',
        goal: 1,
        entities: {},
        rules: [
          {
            on: { type: 'joint', joint: 'shaft', metric: 'angleRad', direction: 'rising', at: 1.5 },
            actions: [{ type: 'finish', status: 'won' }],
          },
          { on: { type: 'timer', ticks: 1 }, actions: [{ type: 'finish', status: 'lost' }] },
        ],
      },
    })
    await verifyOfflineWin(t, frame, { inputs: [{ x: 0, y: 0, ticks: 1 }] })
  },
)
