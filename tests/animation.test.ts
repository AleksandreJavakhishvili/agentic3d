import assert from 'node:assert/strict'
import { test } from 'node:test'
import example from '../examples/animation.json' with { type: 'json' }
import { animationSchema, sampleScene, validateAnimation } from '../src/animation.js'
import { sceneSchema } from '../src/schema.js'

const { animation, ...base } = example
const scene = sceneSchema.parse(base)
function animated(tracks: unknown = animation.tracks, loop = false) {
  return { ...scene, animation: animationSchema.parse({ duration: 4, loop, tracks }) }
}
function track(target: string, ...values: unknown[]) {
  return { target, keys: values.map((value, i) => ({ time: i + 1, value })) }
}

test('example loops in both directions and preserves the authored scene', () => {
  const input = sceneSchema.extend({ animation: animationSchema }).parse(example)
  validateAnimation(input)
  const original = structuredClone(input)
  const frame = sampleScene(input, 1)
  assert.deepEqual(frame.parts!.vane.rotation, [0, 0, 90])
  assert.deepEqual(frame.parts!.vane.position, [0, 0, 5.5])
  assert.equal(frame.camera.span, 19.5)
  assert.equal(frame.lights.key.power, 3000)
  assert.deepEqual(sampleScene(input, -3), frame)
  assert.deepEqual(sampleScene(input, 5), frame)
  assert.deepEqual(sampleScene(input, 4), sampleScene(input, 0))
  assert.deepEqual(sampleScene(input, 3).parts!.vane.position, [0, 0, 5.5])
  frame.parts!.base.position[0] = 99
  assert.deepEqual(input, original)
  assert.deepEqual(sampleScene(scene, 1), scene)
})

test('clamps, holds endpoints and interpolates all camera and lighting channels', () => {
  const input = animated([
    track('camera.eye', [10, 20, 30], [20, 10, 40]),
    track('camera.target', [0, 0, 0], [0, 0, 2]),
    track('lights.key.position', [2, 4, 6], [4, 6, 8]),
    track('lights.fill.power', 0),
    track('exposure', -1, 2),
  ])
  const frame = sampleScene(input, 1.5)
  assert.deepEqual(frame.camera.eye, [15, 15, 35])
  assert.deepEqual(frame.camera.target, [0, 0, 1])
  assert.deepEqual(frame.lights.key.position, [3, 5, 7])
  assert.equal(frame.lights.fill.power, 0)
  assert.equal(frame.exposure, 0.5)
  assert.equal(sampleScene(input, -1).exposure, -1)
  assert.equal(sampleScene(input, 5).exposure, 2)
  assert.equal(sampleScene(animated(), 5).parts!.vane.rotation![2], 360)
})

test('Euler interpolation wraps in either direction and preserves half turns', () => {
  const input = animated([track('parts.vane.rotation', [350, 10, 90], [10, 350, -90])])
  assert.deepEqual(sampleScene(input, 1.5).parts!.vane.rotation, [360, 0, 0])
  assert.deepEqual(sampleScene(input, 2).parts!.vane.rotation, [10, 350, -90])
})

test('rejects missing or inherited targets, non-finite time and degenerate camera samples', () => {
  for (const name of [
    'parts.form.position',
    'parts.constructor.rotation',
    'lights.unknown.power',
    'lights.toString.position',
  ]) {
    const input = animated([track(name, name.endsWith('power') ? 1 : [0, 0, 0])])
    assert.throws(() => validateAnimation(input), /Missing/)
    assert.throws(() => sampleScene(input, 0), /Missing/)
  }
  for (const time of [NaN, Infinity, -Infinity]) assert.throws(() => sampleScene(scene, time), /finite/)
  const input = animated([track('camera.eye', [-1, 0, 3], [1, 0, 3])])
  assert.throws(() => sampleScene(input, 1.5), /coincide/)
})

test('strict schema rejects malformed, conflicting and out-of-bounds data', () => {
  const exposure = track('exposure', 0, 1)
  for (const change of [
    { extra: true },
    { loop: 1 },
    ...[0, -1, Infinity, NaN, 3601].map((duration) => ({ duration })),
    { tracks: [] },
    { tracks: [exposure, exposure] },
    ...[
      { ...exposure, extra: true },
      track('exposure'),
      track('camera.span', 0),
      track('exposure', 9),
      track('lights.key.power', -1),
      track('lights.key.power', 1e6 + 1),
      track('parts.vane.rotation', [0, 0, 10001]),
      track('camera.target', [1, 2]),
      track('camera.eye', 0),
      track('exposure', NaN),
      track('parts.vane.dimensions', [1, 2, 3]),
      track('lights.__proto__.power', 1),
      { ...exposure, keys: [{ time: 1, value: 1, extra: true }] },
      ...[[-1], [5], [2, 1], [1, 1], Array.from({ length: 1025 }, (_, i) => i / 1024)].map((times) => ({
        ...exposure,
        keys: times.map((time) => ({ time, value: 0 })),
      })),
    ].map((t) => ({ tracks: [t] })),
  ])
    assert.equal(
      animationSchema.safeParse({ ...animation, ...change }).success,
      false,
      JSON.stringify(change),
    )
})

test('bounds the number of distinct tracks and total key count', () => {
  function tracks(count: number, length: number) {
    const keys = Array.from({ length }, (_, i) => ({ time: i / length, value: 0 }))
    return Array.from({ length: count }, (_, i) => ({ target: 'lights.l' + i + '.power', keys }))
  }
  for (const [count, length, ok] of [
    [256, 64, true],
    [257, 1, false],
    [256, 65, false],
  ] as const)
    assert.equal(animationSchema.safeParse({ duration: 1, tracks: tracks(count, length) }).success, ok)
})
