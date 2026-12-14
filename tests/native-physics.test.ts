import assert from 'node:assert/strict'
import test from 'node:test'
import base from '../examples/physics.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'
function sphere(x: number, z = 4) {
  return { shape: 'sphere', dimensions: [2, 2, 2], position: [x, 0, z], material: 'brass' }
}
const dynamic = { shape: 'sphere', type: 'dynamic', mass: 1, restitution: 1, friction: 0 }
const fixed = { shape: 'box', type: 'fixed', restitution: 1, friction: 0 }
function setup(parts: object, bodies: object, gravity = [0, 0, 0]) {
  return evaluate({ ...base, parts, physics: { backend: 'native', dt: 1 / 120, bodies, gravity } })
}
test('equal spheres exchange momentum and replay identically', async () => {
  const frame = setup(
    { left: sphere(-3), right: sphere(0) },
    { left: { ...dynamic, velocity: [120, 0, 0] }, right: dynamic },
  )
  const initial = structuredClone(frame)
  const result = await simulate(frame, 4, 1)
  assert.deepEqual(result.frames[1].contacts, [['left', 'right']])
  const { left, right } = result.frames[4].transforms
  assert.ok(Math.abs(left[12] + 2) < 1e-8)
  assert.ok(Math.abs(right[12] - 3) < 1e-8)
  assert.deepEqual(frame, initial)
  assert.deepEqual(result, await simulate(frame, 4, 1))
})
test('unequal masses conserve momentum and elastic kinetic energy', async () => {
  const frame = setup(
    { light: sphere(-3), heavy: sphere(0) },
    { light: { ...dynamic, velocity: [120, 0, 0] }, heavy: { ...dynamic, mass: 3 } },
  )
  const result = await simulate(frame, 4, 1)
  const [prev, next] = result.frames.slice(-2).map((f) => f.transforms)
  const v = (id: string) => (next[id][12] - prev[id][12]) * 120
  assert.ok(Math.abs(v('light') + 3 * v('heavy') - 120) < 1e-7)
  assert.ok(Math.abs(v('light') ** 2 + 3 * v('heavy') ** 2 - 120 ** 2) < 1e-5)
})
test('adaptive subdivisions intercept a fast sphere and thin wall', async () => {
  const wall = { ...sphere(0), shape: 'box', dimensions: [0.01, 10, 10] }
  const frame = setup(
    { ball: sphere(-5), wall },
    { ball: { ...dynamic, velocity: [2400, 0, 0] }, wall: fixed },
  )
  const { frames } = await simulate(frame, 1, 1)
  assert.ok(Math.abs(frames[1].transforms.ball[12] + 17.01) < 1e-8)
  assert.deepEqual(frames[1].contacts, [['ball', 'wall']])
})
test('a sphere stays supported at rest for ten seconds', async () => {
  const surface = { ...sphere(0, -1), shape: 'box', dimensions: [50, 50, 2] }
  const frame = setup(
    { ball: sphere(0, 12), surface },
    { ball: { ...dynamic, restitution: 0 }, surface: { ...fixed, restitution: 0 } },
    [0, 0, -9810],
  )
  const result = await simulate(frame, 1200, 120)
  for (const state of result.frames.slice(1)) {
    assert.deepEqual(state.contacts, [['ball', 'surface']])
    assert.ok(Math.abs(state.transforms.ball[14] - 1) < 1e-8)
  }
})
test('does not silently approximate unsupported native bodies', () => {
  assert.throws(() => setup({ ball: sphere(0) }, { ball: { ...dynamic, shape: 'cylinder' } }), /rapier/)
})
