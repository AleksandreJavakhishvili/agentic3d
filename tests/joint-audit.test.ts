import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openPhysics, evaluate, type JointSolve, verifyJointSolves, jointSource } from '../src/sdk.js'
import dial from '../examples/dial-catch.json' with { type: 'json' }
import weight from '../examples/counterweight.json' with { type: 'json' }
import scene from '../examples/glancing.json' with { type: 'json' }

const enabled = { skip: !process.env.TEST_LEAN }
const game = evaluate({ ...dial, physics: { ...dial.physics, backend: 'native' } })
async function observe(frame: typeof game, steps = 1) {
  const samples: JointSolve[] = []
  const world = await openPhysics(frame, { onJointSolve: (s) => samples.push(s) })
  try {
    if (frame === game) world.setMotorTarget('slide', 20)
    for (let i = 0; i < steps; i++) world.step()
    return { samples, state: world.jointState(), transforms: world.transforms() }
  } finally {
    world.free()
  }
}

test('joint evidence is deterministic and requires every dynamic endpoint', async () => {
  const { samples, state, transforms } = await observe(game)
  assert.equal(samples.length, 2)
  assert.deepEqual((await observe(game)).samples, samples)
  const world = await openPhysics(game)
  try {
    world.setMotorTarget('slide', 20)
    world.step()
    assert.deepEqual(world.jointState(), state)
    assert.deepEqual(world.transforms(), transforms)
  } finally {
    world.free()
  }
  const missing = structuredClone(samples)
  missing[0].bodies.pop()
  await assert.rejects(jointSource(missing), /dynamic endpoint/)
  await assert.rejects(openPhysics(evaluate(dial), { onJointSolve: () => {} }), /native joints/)
})
test(
  'joint effort and momentum reject independent corruption in a shared mechanism',
  enabled,
  async () => {
    const { samples } = await observe(game)
    assert.equal((await verifyJointSolves(samples)).status, 'verified')
    for (const change of ['spin', 'drive', 'arm']) {
      const mutated = structuredClone(samples)
      const s = mutated[1]
      const hinge = s.joints.find((j) => j.type === 'hinge')!
      if (change === 'drive') hinge.drive += 1
      else if (change === 'arm') hinge.armB[0] += 2
      else s.bodies[0].after.spin[2] += 1
      const result = await verifyJointSolves(mutated)
      assert.equal(result.status, 'rejected', JSON.stringify(result))
      if (result.status === 'rejected') {
        assert.equal(result.failedCheck, change === 'drive' ? 'joint' : 'jointBody')
        assert.equal(result.failedSample, 1)
      }
    }
  },
)
test('joint balance reconstructs compound inertia for fixed and ball mounts', enabled, async () => {
  const observations: JointSolve[] = []
  for (const type of ['ball', 'fixed']) {
    const frame = evaluate({
      ...weight,
      physics: {
        ...weight.physics,
        joints: { mount: { a: 'beam', b: 'hook', type, anchorA: [2, 0, 0] } },
      },
    })
    const { samples } = await observe(frame)
    assert.equal(samples[0].bodies[0].assembly?.parts.length, 3)
    observations.push(...samples)
  }
  const result = await verifyJointSolves(observations)
  assert.equal(result.status, 'verified', JSON.stringify(result))
})
test('external stop impulses balance a loaded slider and cannot be dropped', enabled, async () => {
  const box = { shape: 'box', dimensions: [2, 2, 2], material: 'blue' }
  const frame = evaluate({
    ...scene,
    parts: {
      base: { ...box, position: [-4, 0, 0] },
      link: { ...box, position: [0, 0, 0] },
      wall: { ...box, position: [2, 0, 0] },
    },
    physics: {
      backend: 'native',
      gravity: [0, 0, 0],
      bodies: {
        base: { shape: 'box', type: 'fixed' },
        wall: { shape: 'box', type: 'fixed' },
        link: { shape: 'box', type: 'dynamic' },
      },
      joints: {
        drive: {
          type: 'slider',
          a: 'base',
          b: 'link',
          axis: [1, 0, 0],
          motor: { velocity: 2, damping: 200, maxEffort: 100 },
        },
      },
    },
  })
  const { samples } = await observe(frame)
  const body = samples[0].bodies[0]
  assert.ok(body.contactLinear[0] < -0.1)
  const result = await verifyJointSolves(samples)
  assert.equal(result.status, 'verified', JSON.stringify(result))
  body.contactLinear.fill(0)
  assert.equal((await verifyJointSolves(samples)).status, 'rejected')
})

test('a disabled support excludes only its own mount and disconnected endpoint', async (t) => {
  const samples: JointSolve[] = []
  const frame = evaluate({
    ...dial,
    parts: { ...dial.parts, extra: { ...dial.parts.rider, position: [200, 0, 0] } },
    physics: {
      ...dial.physics,
      backend: 'native',
      bodies: { ...dial.physics.bodies, extra: dial.physics.bodies.rider },
      joints: { ...dial.physics.joints, extraMount: { a: 'hub', b: 'extra', type: 'fixed' } },
    },
  })
  const world = await openPhysics(frame, { onJointSolve: (s) => samples.push(s) })
  t.after(() => world.free())
  world.enable('hub', false)
  world.step()
  assert.ok(samples.length > 0)
  assert.deepEqual(
    samples[0].joints.map((j) => j.name),
    ['slide'],
  )
  assert.ok(!samples[0].bodies.some((b) => b.name === 'extra'))
  await jointSource(samples)
})

test(
  'opposing drive and travel limit impulses on two free bodies survive reconstruction',
  enabled,
  async () => {
    const frame = evaluate({
      ...scene,
      physics: {
        backend: 'native',
        gravity: [0, 0, 0],
        bodies: {
          left: { type: 'dynamic', shape: 'sphere', mass: 2 },
          right: { type: 'dynamic', shape: 'sphere', mass: 1 },
        },
        joints: {
          rail: {
            type: 'slider',
            a: 'left',
            b: 'right',
            axis: [1, 0, 0],
            limits: [-1, 0],
            motor: { velocity: 10, damping: 50, maxEffort: 100 },
          },
        },
      },
    })
    const { samples } = await observe(frame)
    const row = samples[0].joints[0]
    assert.ok(row.drive > 0 && row.limit < 0)
    assert.equal(samples[0].bodies.length, 2)
    const result = await verifyJointSolves(samples)
    assert.equal(result.status, 'verified', JSON.stringify(result))
    row.limit = 0
    assert.equal((await verifyJointSolves(samples)).status, 'rejected')
  },
)
