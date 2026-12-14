import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/resonance.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'
import { sampleScene } from '../src/animation.js'
import { freezeMotion, motionFrames } from '../src/motion.js'
import { simulate } from '../src/physics.js'

for (const backend of ['native', 'rapier']) {
  test(backend + ' drives independent prefab springs from a shared local track', async () => {
    const frame = evaluate({ ...example, physics: { ...example.physics, backend } })
    const { frames } = await simulate(frame, 96, 96)
    const { transforms, springLoads } = frames[1]
    assert.equal(Object.keys(springLoads!).length, 5)
    assert.ok(Number.isFinite(springLoads!.coral_wire))
    assert.ok(Math.abs(transforms.coral_pin[12] + 51) < 0.001)
    assert.ok(Math.abs(transforms.honey_pin[12] + 33) < 0.001)
    assert.ok(Math.abs(transforms.coral_bob[12] + 56) > 0.1)
    const frozen = await freezeMotion(frame.scene, 0.4)
    assert.equal(frozen.instances, undefined)
    const objects = evaluate(frozen).model.objects
    for (const id of ['coral_cord', 'honey_cord', 'iris_bob']) {
      assert.ok(
        objects[id].matrix.every((x, i) => Math.abs(x - transforms[id][i]) < 0.001),
        id,
      )
    }
  })
}
test('instance and definition motion compose through parents with underscores', async () => {
  const { pin } = example.prefabs.chime.parts
  const scene = evaluate({
    ...example,
    prefabs: {
      arm: {
        parts: {
          hub: { ...pin, position: [0, 0, 0] },
          pin_a: { ...pin, position: [2, 0, 0], parent: 'hub' },
        },
        bodies: { pin_a: example.prefabs.chime.bodies.pin },
      },
    },
    instances: {
      left_arm: { prefab: 'arm', position: [10, 0, 0] },
      right_arm: { prefab: 'arm', position: [30, 0, 0] },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'instances.left_arm.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 90] },
          ],
        },
        {
          target: 'prefabs.arm.parts.hub.position',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [4, 0, 0] },
          ],
        },
      ],
    },
  }).scene
  const sampled = sampleScene(scene, 1)
  assert.equal(sampled.parts?.left_arm_pin_a, undefined)
  assert.equal(scene.instances!.left_arm.rotation, undefined)
  const end = (await simulate(evaluate(scene), 240, 240)).frames[1].transforms
  for (const [name, x, y] of [
    ['left_arm_pin_a', 10, 6],
    ['right_arm_pin_a', 36, 0],
  ] as const) {
    for (const matrix of [end[name], evaluate(sampled).model.objects[name].matrix]) {
      assert.ok(Math.abs(matrix[12] - x) < 0.001 && Math.abs(matrix[13] - y) < 0.001)
    }
  }
})
test('reject dangling prefab links, ambiguous spring names and conflicting tracks', () => {
  const copy = structuredClone(example)
  const wire = copy.prefabs.chime.springs.wire
  wire.a = 'iris_pin'
  assert.throws(() => evaluate(copy), /Unknown local body/)
  wire.a = 'pin'
  wire.visual = 'missing'
  assert.throws(() => evaluate(copy), /Unknown local visual/)
  assert.throws(
    () =>
      evaluate({
        ...example,
        physics: { ...example.physics, springs: { iris_wire: example.prefabs.chime.springs.wire } },
      }),
    /Duplicate physics spring/,
  )
  const extra = (target: string) =>
    evaluate({
      ...example,
      animation: {
        ...example.animation,
        tracks: [...example.animation.tracks, { target, keys: [{ time: 0, value: [0, 0, 0] }] }],
      },
    })
  assert.throws(() => extra('instances.none.position'), /Missing instance/)
  assert.throws(() => extra('prefabs.chime.parts.none.position'), /Missing prefab part/)
  assert.throws(() => extra('prefabs.chime.parts.cord.position'), /Spring visual/)
  assert.throws(() => motionFrames(extra('instances.iris.position').scene, [0]), /conflicts/)
})
