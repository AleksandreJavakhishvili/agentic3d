import assert from 'node:assert/strict'
import { test } from 'node:test'
import example from '../examples/animation.json' with { type: 'json' }
import {
  animationSchema,
  rotationTravel,
  sampleTrack,
  sampleScene,
  validateAnimation,
} from '../src/animation.js'
import { sceneSchema } from '../src/schema.js'

const { animation, ...base } = example
const scene = sceneSchema.parse(base)
function animated(tracks: unknown = animation.tracks, loop = false) {
  return { ...scene, animation: animationSchema.parse({ duration: 4, loop, tracks }) }
}
function track(target: string, ...values: unknown[]) {
  return { target, keys: values.map((value, i) => ({ time: i + 1, value })) }
}

test('rotation travel follows keyed easing, direction changes and loop seams', () => {
  const path = track('parts.vane.rotation', [0, 0, 350], [0, 0, 10], [0, 0, -350])
  for (const interpolation of ['step', 'linear', 'smoothstep']) {
    const { animation } = animated([{ ...path, interpolation }], true)
    const at = rotationTravel(animation, animation.tracks[0])
    // Short 20 degree wrap, explicit 360 degree reversal, 20 degree seam.
    assert.equal(at(1.25), interpolation === 'step' ? 0 : interpolation === 'linear' ? 5 : 3.125)
    assert.equal(at(2), 20)
    assert.equal(at(3), 380)
    assert.equal(at(4), 400)
    assert.equal(at(4 * 1000 + 3), 400380)
  }
})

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

test('each track chooses its own interpolation and defaults to linear', () => {
  const input = animated([
    track('exposure', 0, 8),
    { ...track('camera.span', 1, 9), interpolation: 'linear' },
    { ...track('lights.key.power', 0, 64), interpolation: 'smoothstep' },
    { ...track('camera.target', [0, 8, 2], [8, 0, 2]), interpolation: 'linear' },
    { ...track('parts.vane.rotation', [350, 10, 0], [10, 350, 360]), interpolation: 'smoothstep' },
    { ...track('lights.fill.position', [1, 2, 3], [4, 5, 6]), interpolation: 'step' },
  ])
  const frame = sampleScene(input, 1.25)
  assert.equal(frame.exposure, 2)
  assert.equal(frame.camera.span, 3)
  assert.equal(frame.lights.key.power, 10)
  assert.deepEqual(frame.camera.target, [2, 6, 2])
  assert.deepEqual(frame.parts!.vane.rotation, [353.125, 6.875, 56.25])
  assert.deepEqual(frame.lights.fill.position, [1, 2, 3])
})

for (const [interpolation, quarter] of [
  ['step', 0],
  ['linear', 2],
  ['smoothstep', 1.25],
  ['smootherstep', 0.828125],
] as const) {
  test(interpolation + ' holds endpoints, hits exact keys and wraps in both directions', () => {
    const keys = [
      { time: 1, value: 0 },
      { time: 2, value: 8 },
      { time: 4, value: 4 },
    ]
    const tracks = [
      { target: 'exposure', interpolation, keys },
      {
        target: 'parts.vane.position',
        interpolation,
        keys: keys.map(({ time, value }) => ({ time, value: [value, 8 - value, 1] })),
      },
    ]
    const input = animated(tracks)
    const loop = animated(tracks, true)
    for (const [time, expected] of [
      [-1, 0],
      [1, 0],
      [1.25, quarter],
      [2, 8],
      [2.5, 8 - quarter / 2],
      [4, 4],
      [5, 4],
    ]) {
      const frame = sampleScene(input, time)
      assert.equal(frame.exposure, expected)
      assert.deepEqual(frame.parts!.vane.position, [expected, 8 - expected, 1])
    }
    for (const time of [-1.5, 6.5]) assert.deepEqual(sampleScene(loop, time), sampleScene(loop, 2.5))
    assert.deepEqual(sampleScene(loop, 4), sampleScene(loop, 0))
  })
}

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
    { interpolation: 'step' },
    ...[0, -1, Infinity, NaN, 3601].map((duration) => ({ duration })),
    { tracks: [] },
    { tracks: [exposure, exposure] },
    ...[
      { ...exposure, extra: true },
      { ...exposure, interpolation: 'cubic' },
      { ...track('camera.eye', [1, 2, 3]), interpolation: null },
      { ...exposure, keys: [{ time: 1, value: 1, interpolation: 'step' }] },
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

test('a focus pull interpolates lens settings independently of composition', () => {
  const input = animated([track('camera.aperture', 0, 4), track('camera.focusDistance', 8, 12)])
  const { camera } = sampleScene(input, 1.5)
  assert.deepEqual(camera, { ...scene.camera, aperture: 2, focusDistance: 10 })
  assert.equal(input.camera.aperture, undefined)
  assert.throws(() => animated([track('camera.focusDistance', 0, 1)]))
  assert.throws(() => animated([track('camera.aperture', -1, 0)]))
})

test('uniform cubic part positions preserve endpoints and blend across controls', () => {
  const path = {
    ...track('parts.vane.position', [1, 0, 0], [1, 6, 0], [1, 0, 0], [1, 0, 0]),
    interpolation: 'bspline',
  }
  const t = animated([path]).animation.tracks[0]
  assert.deepEqual(sampleTrack(t, 0), [1, 0, 0])
  assert.deepEqual(sampleTrack(t, 4), [1, 0, 0])
  const y = (time: number) => (sampleTrack(t, time) as number[])[1]
  assert.ok(Math.abs(y(2) - 4) < 1e-12)
  assert.ok(Math.abs(y(2.5) - 2.875) < 1e-12)
  assert.ok(Math.abs(y(2.0001) + y(1.9999) - 2 * y(2)) < 2e-7)
  assert.throws(() => animated([{ ...path, target: 'parts.vane.rotation' }]))
  assert.equal(
    animationSchema.safeParse({ duration: 4, tracks: [{ ...path, keys: path.keys.slice(0, 1) }] })
      .success,
    false,
  )
  path.keys[1].time = 1.6
  assert.throws(() => animated([path]), /evenly spaced/)
})

test('localized timing preserves spline poses, step boundaries and full loop travel', async () => {
  const { retimeAnimation, playbackTime, sourceTime } = await import('../src/sdk.js')
  const source = animated(
    [
      { ...track('parts.vane.rotation', [0, 0, 0], [0, 0, 360], [0, 0, 720]), interpolation: 'step' },
      { ...track('parts.vane.position', [0, 0, 1], [1, 2, 3], [3, 2, 1]), interpolation: 'bspline' },
      track('lights.key.power', 100, 500),
      track('camera.span', 20, 40),
    ],
    true,
  )
  const delayed = retimeAnimation(source, 4, { start: 1, end: 3 })
  const a = delayed.animation!
  assert.equal(a.duration, 10)
  assert.deepEqual(a.tracks, source.animation.tracks)
  assert.equal(source.animation.duration, 4)
  const at = rotationTravel(a, a.tracks[0])
  assert.equal(at(4.999), 0)
  assert.equal(at(5), 360)
  assert.equal(at(9), 720)
  assert.equal(at(19) - at(10), 720)
  for (const t of [0.25, 1, 1.25, 1.5, 2, 2.75, 3, 3.75]) {
    const played = playbackTime(a, t)
    assert.ok(Math.abs(sourceTime(a, played) - t) < 1e-12)
    const orig = sampleScene(source, t),
      next = sampleScene(delayed, played)
    assert.deepEqual(next.parts, orig.parts)
    assert.deepEqual(next.lights, orig.lights)
    assert.deepEqual(next.camera, orig.camera)
  }
  const nested = retimeAnimation(delayed, 1.5, { start: 5, end: 7 })
  const combined = retimeAnimation(nested, 2).animation!
  assert.equal(combined.duration, 22)
  for (let i = 0; i <= 128; i++) {
    const t = i / 16
    assert.ok(Math.abs(sourceTime(combined, playbackTime(combined, t)) - t) < 1e-12)
  }
  assert.throws(() => animationSchema.parse({ ...a, duration: 6 }))
  assert.throws(() => retimeAnimation(source, 1.5, { start: 0, end: 5 }))
  assert.throws(() => retimeAnimation(source, 1.5, { start: 2, end: 2 }))
})
