import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/physics.json' with { type: 'json' }
import { physicsSchema, simulate, validatePhysics } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

const { physics, ...scene } = example
function fixture(config: unknown = physics) {
  const frame = evaluate(scene)
  Object.assign(frame.scene, { physics: physicsSchema.parse(config) })
  return frame
}

test('gravity and velocity use millimetres and seconds, with exact sampling endpoints', async () => {
  const frame = fixture()
  const result = await simulate(frame, 6, 4)
  assert.equal(result.dt, 1 / 120)
  assert.deepEqual(
    result.frames.map((f) => f.step),
    [0, 4, 6],
  )
  const m = result.frames[2].transforms.marble
  assert.ok(Math.abs(m[12] - (-40 + 260 * 0.05)) < 0.001)
  assert.ok(Math.abs(m[14] - (50 - (9810 * 0.05 ** 2) / 2)) < 1)
  assert.deepEqual((await simulate(frame, 0, 4)).frames, result.frames.slice(0, 1))
})

test('the marble lands on the tray and rebounds from the stop', async () => {
  const frame = fixture()
  const { frames } = await simulate(frame, 120, 1)
  for (const { transforms } of frames) {
    assert.deepEqual(transforms.tray, frame.model.objects.tray.matrix)
    assert.ok(transforms.marble[14] > 5)
  }
  const xs = frames.map((f) => f.transforms.marble[12])
  assert.ok(Math.max(...xs) > 45 && Math.max(...xs) < 50)
  assert.ok(xs.at(-1)! < 20)
  assert.ok(Math.abs(frames.at(-1)!.transforms.marble[14] - 6) < 0.25)
})

test('restore initial transforms and replay exactly, regardless of sampling stride', async () => {
  const frame = fixture()
  const original = structuredClone(frame)
  const run = await simulate(frame, 113, 7)
  assert.deepEqual(frame, original)
  const { transforms } = run.frames.at(-1)!
  for (const [name, matrix] of Object.entries(transforms))
    frame.model.objects[name].matrix = matrix.slice()
  assert.notDeepEqual(frame, original)
  for (const [name, matrix] of Object.entries(run.frames[0].transforms))
    frame.model.objects[name].matrix = matrix.slice()
  assert.deepEqual(frame, original)
  assert.deepEqual(await simulate(frame, 113, 7), run)
  assert.deepEqual((await simulate(frame, 113, 113)).frames.at(-1), run.frames.at(-1))
})

test('a rotating dynamic box preserves nonuniform scale and initial orientation', async () => {
  const frame = fixture({
    dt: 0.01,
    gravity: [0, 0, 0],
    bodies: { tray: { type: 'dynamic', shape: 'box', angularVelocity: [0, 0, Math.PI] } },
  })
  frame.model.objects.tray.matrix = [0, 120, 0, 0, -48, 0, 0, 0, 0, 0, 6, 0, 0, 0, -3, 1]
  const { frames } = await simulate(frame, 50, 50)
  const expected = [-120, 0, 0, 0, 0, -48, 0, 0, 0, 0, 6, 0, 0, 0, -3, 1]
  frames[1].transforms.tray.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 0.01))
})

test('strict configuration, object references and step validation', async () => {
  const plain = evaluate(scene)
  validatePhysics(plain)
  await assert.rejects(simulate(plain, 1, 1), /no physics/)
  assert.throws(() => fixture({ ...physics, typo: true }))
  assert.throws(() => fixture({ bodies: { tray: { ...physics.bodies.tray, velocity: [0, 0, 0] } } }))
  assert.throws(() => validatePhysics(fixture({ bodies: { missing: physics.bodies.stop } })), /missing/)
  await assert.rejects(simulate(fixture(), 1.5, 1), /steps/)
  await assert.rejects(simulate(fixture(), 1, 0), /stride/)
})

test('a cylinder rests on its local Z base', async () => {
  const frame = fixture({
    bodies: { tray: physics.bodies.tray, marble: { type: 'dynamic', shape: 'cylinder' } },
  })
  frame.model.objects.marble.matrix = [12, 0, 0, 0, 0, 12, 0, 0, 0, 0, 4, 0, 0, 0, 25, 1]
  const { frames } = await simulate(frame, 120, 120)
  assert.ok(Math.abs(frames[1].transforms.marble[14] - 2) < 0.25)
})
