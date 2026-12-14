import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, freezeSimulation, openPhysics } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import example from '../examples/physics.json' with { type: 'json' }

const medium = {
  flowMmS: [0, 0, 0] as [number, number, number],
  densityKgM3: 2,
  dragAreaMm2: { ball: 100000 },
}
function sample(backend: string, gravity = 0, velocity = 10000, dt = 0.01) {
  return evaluate({
    ...example,
    parts: {
      ball: { shape: 'sphere', material: 'brass', dimensions: [500, 500, 500], position: [0, 0, 0] },
    },
    physics: {
      backend,
      gravity: [0, 0, gravity],
      dt,
      medium,
      bodies: { ball: { type: 'dynamic', shape: 'sphere', mass: 1, velocity: [velocity, 0, 0] } },
    },
  })
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' quadratic coasting converges as the timestep decreases', async () => {
    // v(t) = v0 / (1 + k v0 t / m), k=0.1 kg/m
    const errors = []
    for (const steps of [100, 400]) {
      const frame = sample(backend, 0, 10000, 1 / steps)
      const run = await simulate(frame, steps, 1, { observe: ['ball'] })
      assert.equal(run.frames[1].appliedLoads!.ball.newtons[0], -10)
      const last = run.frames.at(-1)!
      errors.push(Math.abs(last.motion!.ball.velocityMmS[0] - 5000))
      assert.deepEqual((await simulate(frame, steps, steps, { observe: ['ball'] })).frames.at(-1), last)
    }
    assert.ok(errors[1] < 5 && errors[1] < errors[0] / 3, JSON.stringify(errors))
  })
  test(backend + ' falling body reaches force balance at terminal speed', async () => {
    const result = await simulate(sample(backend, -10000, 0), 700, 700, { observe: ['ball'] })
    const last = result.frames.at(-1)!
    assert.ok(Math.abs(last.motion!.ball.velocityMmS[2] + 10000) < 1)
    assert.ok(Math.abs(last.appliedLoads!.ball.newtons[2] - 10) < 0.002)
  })
  test(
    backend + ' drag follows impulses and combines with live forces, disabled bodies skip it',
    async (t) => {
      const frame = sample(backend, 0, 0)
      const world = await openPhysics(
        evaluate({
          ...frame.scene,
          physics: {
            ...frame.scene.physics,
            impulses: [{ step: 1, target: 'ball', vector: [0, 10000, 0] }],
          },
        }),
      )
      t.after(() => world.free())
      world.force({ target: 'ball', newtons: [0, 2, 0], ticks: 1 })
      world.step()
      assert.deepEqual(world.appliedLoads().ball.newtons, [0, -8, 0])
      world.enable('ball', false)
      world.step()
      assert.deepEqual(world.appliedLoads(), {})
    },
  )
  test(backend + ' stiff drag cannot reverse relative motion', async (t) => {
    const frame = sample(backend)
    const world = await openPhysics(
      evaluate({
        ...frame.scene,
        physics: {
          ...frame.scene.physics,
          medium: { ...medium, densityKgM3: 1000, flowMmS: [3000, 0, 0] },
        },
      }),
    )
    t.after(() => world.free())
    world.step()
    assert.ok(Math.abs(world.motion('ball').velocityMmS[0] - 3000) < 0.01)
  })
}
test('flow overrides replay in a pinned capture without changing the scene', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = sample('native', 0, 0).scene
  const { revision } = await studio.call('replace', { base: 1, scene, label: 'air' })
  const args = { revision, steps: 100, capture: true as const, observe: ['ball'] }
  const run = await studio.call('simulate', { ...args, medium: { ...medium, flowMmS: [0, 10000, 0] } })
  assert.ok(run.frames.at(-1)!.motion!.ball.velocityMmS[1] > 5000)
  const held = await freezeSimulation(scene, run.capture!.simulation)
  assert.ok(
    evaluate(held).model.objects.ball.matrix.every(
      (v, i) => v === run.frames.at(-1)!.transforms.ball[i],
    ),
  )
  const vacuum = await studio.call('simulate', { ...args, medium: null })
  assert.equal(vacuum.capture!.simulation.medium, null)
  assert.equal(vacuum.frames.at(-1)!.appliedLoads, undefined)
  assert.equal((await studio.call('simulate', args)).frames.at(-1)!.motion!.ball.velocityMmS[1], 0)
  await assert.rejects(
    studio.call('simulate', { ...args, medium: { ...medium, dragAreaMm2: { missing: 1 } } }),
    /dynamic body/,
  )
})
