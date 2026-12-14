import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { catchScene } from '../examples/catch.js'
import { evaluate, openPhysics } from '../src/sdk.js'

function layers(cross = false, free = false) {
  const scene = catchScene()
  const part = scene.parts!.net
  const mesh = { positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], indices: [0, 1, 2, 0, 2, 3] }
  return evaluate({
    ...scene,
    assets: { weave: mesh },
    parts: {
      lower: { ...part, position: [0, 0, 0], dimensions: cross ? [40, 4, 1] : [40, 40, 1] },
      upper: { ...part, position: [0, 0, free ? 0.8 : 4], dimensions: cross ? [4, 40, 1] : [6, 6, 1] },
    },
    physics: {
      backend: 'native',
      dt: 1 / 240,
      substeps: 2,
      gravity: [0, 0, free ? 0 : -9810],
      bodies: {},
      cloth: {
        lower: { radius: 0.5, mass: 0.02, pins: free ? [] : [0, 1, 2, 3] },
        upper: { radius: 0.5, mass: 0.01 },
      },
    },
  })
}
type World = Awaited<ReturnType<typeof openPhysics>>
const heights = (world: World, name = 'upper') =>
  Array.from(world.clothPositions(name)).filter((_, i) => i % 3 === 2)
for (const cross of [false, true])
  test(
    cross
      ? 'crossed strips are supported even with no vertices over the other strip'
      : 'a small patch lands inside coarse triangles',
    async (t) => {
      const w = await openPhysics(layers(cross))
      t.after(() => w.free())
      for (let i = 0; i < 60; i++) w.step()
      assert.deepEqual(w.contacts(), [['lower', 'upper']])
      for (const z of heights(w)) assert.ok(Math.abs(z - 1) < 0.02, String(z))
      assert.deepEqual(heights(w, 'lower'), [0, 0, 0, 0])
      w.setCollisions('lower', [])
      assert.deepEqual(w.contacts(), [])
      for (let i = 0; i < 20; i++) w.step()
      assert.ok(heights(w).every((z) => z < 0))
    },
  )
test('sheet separation preserves the free center of mass', async (t) => {
  const w = await openPhysics(layers(false, true))
  t.after(() => w.free())
  const sum = (name: string) => heights(w, name).reduce((a, b) => a + b)
  const massMoment = () => 2 * sum('lower') + sum('upper')
  const initial = massMoment()
  w.step()
  assert.ok(sum('lower') < 0 && sum('upper') > initial)
  assert.ok(Math.abs(massMoment() - initial) < 1e-5)
})

test('deforming swatch and net keep their surface clearance in sampled motion', async () => {
  const { measureLayers } = await import('../benchmarks/cloth/layers.js')
  const result = await measureLayers()
  assert.ok(result.minimumMm > 0.98 && result.minimumMm <= 1, JSON.stringify(result))
  assert.ok(Math.abs(result.finalMm - 1) < 0.01)
})
test('filters restore sheet contact and the simulator can stop on the same pair', async (t) => {
  const { simulate } = await import('../src/physics.js')
  const frame = layers()
  const run = await simulate(frame, 60, 60, {
    stop: { kind: 'contact', phase: 'begin', pair: ['lower', 'upper'] },
  })
  const world = await openPhysics(frame)
  t.after(() => world.free())
  world.setCollisions('upper', [])
  world.step()
  world.setCollisions('upper')
  assert.ok(run.breakpoint)
  for (let i = 1; i < run.breakpoint.tick; i++) world.step()
  assert.deepEqual(world.contacts(), [['lower', 'upper']])
})

test('coincident free sheets separate consistently without doubling the requested thickness', async (t) => {
  const scene = layers(false, true).scene
  scene.parts!.upper = { ...scene.parts!.lower }
  const w = await openPhysics(evaluate(scene))
  t.after(() => w.free())
  w.step()
  for (const z of heights(w)) assert.ok(Math.abs(z - 2 / 3) < 0.01, String(z))
  for (const z of heights(w, 'lower')) assert.ok(Math.abs(z + 1 / 3) < 0.01, String(z))
})
