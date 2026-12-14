import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/physics.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

function fixture(position: number[], velocity = [0, 0, 0], shape = 'sphere') {
  const material = { restitution: 1, friction: 0 }
  const frame = evaluate({
    ...example,
    parts: {
      ball: { shape: 'sphere', dimensions: [2, 2, 2], position, material: 'brass' },
      post: { shape: 'cylinder', dimensions: [10, 10, 16], position: [0, 0, 0], material: 'rim' },
    },
    physics: {
      backend: 'native',
      gravity: [0, 0, 0],
      dt: 0.01,
      bodies: {
        ball: { type: 'dynamic', shape, velocity, ...material },
        post: { type: 'fixed', shape: 'cylinder', ...material },
      },
    },
  })
  // Local Z maps to world X. Scaled radius 5, half-height 8.
  frame.model.objects.post.matrix = [0, 6, 0, 0, 0, 0, 10, 0, 16, 0, 0, 0, 10, 20, 30, 1]
  return frame
}

function checkPosition(matrix: number[], expected: readonly number[]) {
  expected.forEach((value, i) => {
    const actual = matrix[12 + i]
    assert.ok(Math.abs(actual - value) < 1e-8, `axis ${i} expected ${value}, got ${actual}`)
  })
}

for (const [surface, start, velocity] of [
  ['curved side', [10, 24.2, 35.6], [0, -60, -80]],
  ['positive cap', [20, 22, 30], [-100, 0, 0]],
  ['negative cap', [0, 20, 30], [100, 0, 0]],
  ['rim', [19.2, 26.6, 30], [-60, -80, 0]],
] as const) {
  test(`native sphere rebounds along the oriented cylinder's ${surface} normal`, async () => {
    const frame = fixture([...start], [...velocity])
    const { frames } = await simulate(frame, 2, 1)
    assert.deepEqual(frames[1].contacts, [['ball', 'post']])
    checkPosition(frames[2].transforms.ball, start)
    assert.deepEqual(frames[2].transforms.post, frame.model.objects.post.matrix)
  })
}

for (const [surface, start, expected] of [
  ['side', [10, 20, 34], [10, 20, 36]],
  ['cap', [2.5, 20, 30], [1, 20, 30]],
  ['side from the axis', [10, 20, 30], [10, 26, 30]],
  ['rim', [18.3, 25.4, 30], [18.6, 25.8, 30]],
] as const) {
  test(`native cylinder resolves initial overlap at the ${surface}`, async () => {
    const { frames } = await simulate(fixture([...start]), 1, 1)
    assert.deepEqual(frames[1].contacts, [['ball', 'post']])
    checkPosition(frames[1].transforms.ball, expected)
  })
}

test('native cylinder misses spheres outside the circular side and beyond the rim', async () => {
  for (const start of [
    [10, 24.5, 34.5],
    [18.8, 25.8, 30],
  ]) {
    const { frames } = await simulate(fixture(start), 1, 1)
    assert.deepEqual(frames[1].contacts, [])
    checkPosition(frames[1].transforms.ball, start)
  }
})

test('a dynamic cylinder hits a fixed cylinder on a perpendicular axis', async () => {
  const { frames } = await simulate(fixture([10, 27, 30], [0, -100, 0], 'cylinder'), 2, 1)
  assert.deepEqual(frames[1].contacts, [['ball', 'post']])
  checkPosition(frames[2].transforms.ball, [10, 27, 30])
})
