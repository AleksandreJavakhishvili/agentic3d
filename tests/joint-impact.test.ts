import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { jointImpact, jointStress, extendAssembly } from '../examples/joint-stress.js'
import { impactReference } from '../verification/joint-impact.js'
import { evaluate, openPhysics, verifyJointSolves, type JointSolve } from '../src/sdk.js'

function checkMotion(
  world: Awaited<ReturnType<typeof openPhysics>>,
  expected: ReturnType<typeof impactReference>,
  extra: string[] = [],
) {
  for (const [i, name] of ['left', 'middle', 'right', ...extra, 'ball'].entries()) {
    const motion = world.motion(name)
    const { vx, vy, spin } = expected[i]
    assert.ok(Math.abs(motion.velocityMmS[0] - vx) < 1e-8, name + ' X')
    assert.ok(Math.abs(motion.velocityMmS[1] - vy) < 1e-8, name + ' Y')
    assert.ok(Math.abs(motion.spinRadS[2] - spin) < 1e-8, name + ' spin')
  }
}

test('a light link transmits central and oblique impacts with sticking, sliding and release', async () => {
  const samples: JointSolve[] = []
  for (const linkMass of [1e-7, 1e-6, 1e-5, 0.0001, 0.001, 0.01, 1, 100])
    for (const ballMass of [0.1, 1, 10])
      for (const restitution of [0, 0.5, 1])
        for (const friction of [0, 0.01, 0.5])
          for (const sideSpeed of [0, -30, 60]) {
            const observe =
              (linkMass === 0.001 || linkMass === 1e-7) && ballMass === 1 && sideSpeed === -30
            const world = await openPhysics(
              evaluate(jointImpact({ friction, restitution, sideSpeed, ballMass, linkMass })),
              {
                jointResiduals: true,
                onJointSolve: observe
                  ? (s) => {
                      if (s.bodies.some((b) => b.contactLinear[0] !== 0)) samples.push(s)
                    }
                  : undefined,
              },
            )
            try {
              world.step()
              const expected = impactReference(linkMass, ballMass, restitution, friction, sideSpeed)
              checkMotion(world, expected)
              const stats = world.diagnostics()!
              assert.equal(stats.velocityLimitHits, 0)
              if (observe) assert.ok((friction ? stats.frictionBlocks! : stats.normalBlocks!) > 0)
              assert.ok(world.jointResiduals!.summary().linearMmS!.value < 1e-9)
            } finally {
              world.free()
            }
          }
  assert.equal(samples.length, 18)
  if (process.env.TEST_LEAN) {
    const proof = await verifyJointSolves(samples)
    assert.equal(proof.status, 'verified', JSON.stringify(proof))
  }
})

for (const mount of ['boundary', 'motor', 'exponential', 'sustained', 'redundant'] as const)
  test(mount + ' transmits rebound through the locked direction', async (t) => {
    const world = await openPhysics(evaluate(jointImpact({ mount, friction: 0.5 })), {
      jointResiduals: true,
    })
    t.after(() => world.free())
    world.step()
    const outgoing = (120 * (2.001 - 1)) / (2.001 + 1)
    assert.ok(Math.abs(world.motion('ball').velocityMmS[0] - outgoing) < 1e-9)
    assert.ok(world.jointResiduals!.summary().linearMmS!.value < 1e-9)
  })

test('an impact couples two otherwise separate mechanisms', async () => {
  const samples: JointSolve[] = []
  for (const friction of [0, 0.5])
    for (const restitution of [0, 0.5, 1]) {
      const scene = jointImpact({ friction, restitution })
      const physics = scene.physics!
      const ball = physics.bodies.ball
      assert.ok(ball.type === 'dynamic')
      for (const [name, x, mass] of [
        ['pin', 8.5, 0.001],
        ['end', 13.5, 1],
      ] as const) {
        scene.parts![name] = { ...scene.parts!.ball, position: [x, 0, 0] }
        physics.bodies[name] = { ...ball, mass }
      }
      physics.joints!.third = { ...physics.joints!.second, a: 'ball', b: 'pin' }
      physics.joints!.fourth = { ...physics.joints!.second, a: 'pin', b: 'end' }
      const world = await openPhysics(evaluate(scene), {
        jointResiduals: true,
        onJointSolve: (s) => samples.push(s),
      })
      try {
        world.step()
        // Equal masses preserve their mean speed. Relative speed reverses
        // and scales by the coefficient of restitution.
        for (const name of ['left', 'middle', 'right'])
          assert.ok(Math.abs(world.motion(name).velocityMmS[0] + 60 * (1 + restitution)) < 1e-9)
        for (const name of ['ball', 'pin', 'end'])
          assert.ok(Math.abs(world.motion(name).velocityMmS[0] + 60 * (1 - restitution)) < 1e-9)
        assert.ok(world.jointResiduals!.summary().linearMmS!.value < 1e-9)
      } finally {
        world.free()
      }
    }
  if (process.env.TEST_LEAN) {
    const proof = await verifyJointSolves(samples)
    assert.equal(proof.status, 'verified', JSON.stringify(proof))
  }
})

for (const hub of [undefined, 'middle', 'right'] as const)
  test(
    'fixed assembly impacts with ' + (hub ? 'branches on ' + hub : 'a long fixed chain'),
    async () => {
      const samples: JointSolve[] = []
      for (const linkMass of [0.001, 1e-6, 1e-7])
        for (const length of hub ? [13, 32, 128] : [9, 10, 32, 128])
          for (const friction of [0, 0.01, 0.5]) {
            const scene = jointImpact({ linkMass, friction, sideSpeed: -30 })
            const { positions, names } = extendAssembly(scene, length, hub)
            const observe = length === 13 && linkMass === 0.001 && friction === 0.5
            const world = await openPhysics(evaluate(scene), {
              jointResiduals: true,
              onJointSolve: observe
                ? (s) => {
                    if (s.bodies.some((b) => b.contactLinear[0] !== 0)) samples.push(s)
                  }
                : undefined,
            })
            try {
              world.step()
              checkMotion(world, impactReference(linkMass, 1, 1, friction, -30, positions), names)
              const stats = world.diagnostics()!
              assert.ok((friction ? stats.frictionBlocks : stats.normalBlocks) > 0)
              assert.equal(stats.frictionBudgetHits, 0)
              assert.equal(stats.velocityLimitHits, 0)
              const axes = 3 + 6 * (length + 2)
              assert.ok(stats.peakFrictionEntries! <= (hub ? 77 : 60) * axes)
              assert.ok(world.jointResiduals!.summary().linearMmS!.value < 1e-9)
            } finally {
              world.free()
            }
          }
      if (hub) {
        assert.equal(samples.length, 1)
        if (process.env.TEST_LEAN) {
          const proof = await verifyJointSolves(samples)
          assert.equal(proof.status, 'verified', JSON.stringify(proof))
        }
      }
    },
  )

test('an isolated force pulse moves every branch with the same velocity', async () => {
  for (const hub of ['middle', 'right', 'left'] as const) {
    const scene = jointStress()
    extendAssembly(scene, 32, hub)
    const world = await openPhysics(evaluate(scene), { jointResiduals: true })
    try {
      for (let tick = 1; tick <= 5; tick++) {
        world.step()
        const expected = tick < 3 ? 0 : (1000 * world.dt) / 34.001
        for (const name of Object.keys(scene.physics!.bodies)) {
          assert.ok(Math.abs(world.motion(name).velocityMmS[0] - expected) < 1e-9, name)
        }
      }
      assert.ok(world.jointResiduals!.summary().linearMmS!.value < 1e-9)
      assert.ok(world.diagnostics()!.peakFrictionEntries > 0)
    } finally {
      world.free()
    }
  }
})
