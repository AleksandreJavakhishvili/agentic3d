import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio, sceneSchema, type ShapeCast } from '../src/sdk.js'
import ring from '../examples/mesh-clearance.json' with { type: 'json' }
import lift from '../examples/lift-frame.json' with { type: 'json' }

const down: ShapeCast = {
  origin: [0, 0, 10],
  direction: [0, 0, -1],
  maxDistance: 20,
  shape: { type: 'sphere', radius: 1 },
  surface: 'mesh',
}
function near(x: number, y: number) {
  assert.ok(Math.abs(x - y) < 1e-5, x + ' vs ' + y)
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' shape casts measure clearance through the ring with every probe', async (t) => {
    const world = await openPhysics(evaluate({ ...ring, physics: { ...ring.physics, backend } }))
    t.after(() => world.free())
    const [proxy, sphere, box, capsule, cylinder, hull, miss, rim, short] = world.castShapes([
      { ...down, surface: 'collider' },
      down,
      { ...down, shape: { type: 'box', halfExtents: [1, 2, 3], rotation: [0, 90, 0] } },
      { ...down, shape: { type: 'capsule', halfSegment: 2, radius: 1 } },
      { ...down, shape: { type: 'cylinder', halfHeight: 2, radius: 1 } },
      {
        ...down,
        shape: {
          type: 'hull',
          points: [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, -2],
            [0, 0, 1],
          ],
        },
        margin: 0.5,
      },
      { ...down, exclude: ['tray'] },
      { ...down, origin: [10, 0, 10], maxDistance: 7 },
      { ...down, maxDistance: 14.99 },
    ])
    assert.equal(proxy?.body, 'form')
    assert.equal(proxy?.distance, 7)
    for (const [i, hit] of [sphere, box, capsule, cylinder, hull].entries()) {
      assert.equal(hit?.body, 'tray')
      assert.ok(Number.isInteger(hit?.triangle))
      near(hit!.distance, [15, 15, 13, 14, 13.5][i])
      near(hit!.point![2], -6)
    }
    assert.equal(miss, null)
    assert.equal(rim?.body, 'form')
    near(rim!.distance, 7)
    assert.equal(short, null)
  })
  test(
    backend + ' prepared casts follow a translating mesh and predict the moving contact point',
    async (t) => {
      const world = await openPhysics(evaluate({ ...lift, physics: { ...lift.physics, backend } }))
      t.after(() => world.free())
      const q: ShapeCast = { ...down, origin: [4, 0, 0], exclude: ['center', 'rider'] }
      const read = world.prepareShapes([q, { ...q, maxDistance: 0, durationSeconds: 1 }])
      near(read()[0]!.distance, 2)
      for (let i = 0; i < 20; i++) world.step()
      const [frozen, timed] = read()
      near(frozen!.distance, 1.4)
      near(timed!.timeSeconds!, 1.4 / 6)
      near(timed!.point![2], -1)
      assert.equal(timed!.distance, 0)
    },
  )
}
test('mesh verification checks the other faces of the same body and certifies a clear opening', async (t) => {
  const world = await openPhysics(evaluate(lift))
  t.after(() => world.free())
  const q: ShapeCast = { ...down, verify: true, exclude: ['center', 'rider'] }
  const result = world.castReport([
    q,
    { ...q, origin: [4, 0.5, 10] },
    { ...q, origin: [4, 0, -3], maxDistance: 0 },
  ])
  assert.equal(result.castHits[0], null)
  assert.equal(result.castMisses![0]!.pairs, 8)
  assert.equal(result.castMisses![0]!.status, 'separated')
  const hit = result.castHits[1]!
  assert.equal(hit.bounds?.status, 'bounded')
  assert.equal(hit.order?.status, 'first')
  assert.equal(hit.order.others, 7)
  assert.equal(result.castHits[2]?.initialContact, true)
})
test('simulate command exposes triangle identity and shared edge ambiguity', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  await studio.call('replace', { base, scene: sceneSchema.parse(ring), label: 'Cast through ring' })
  const r = await studio.call('simulate', { steps: 0, casts: [{ ...down, verify: true }] })
  const hit = r.frames[0].castHits![0]!
  assert.equal(hit.body, 'tray')
  assert.equal(hit.order?.status, 'ambiguous')
  assert.equal(hit.order.competitor.body, 'tray')
  assert.notEqual(hit.order.competitor.triangle, hit.triangle)
})
