import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { brushScene } from '../examples/brush.js'
import { foldScene } from '../examples/fold.js'
import { evaluate, refinePhysics, openPhysics } from '../src/sdk.js'
import course from '../examples/skywell.json' with { type: 'json' }
import demo from '../examples/replays/skywell.json' with { type: 'json' }
import marble from '../examples/physics.json' with { type: 'json' }

test('fiber refinement reports the worst moving node and preserves authored settings', async (t) => {
  const scene = brushScene()
  delete scene.fibers!.pile.dynamics!.bendHz
  scene.fibers!.pile.count = 16
  const frame = evaluate(scene)
  const world = await openPhysics(frame)
  t.after(() => world.free())
  const buffer = world.strandPositions('pile')
  world.step()
  assert.equal(world.strandPositions('pile', buffer), buffer)
  assert.deepEqual(
    Array.from(buffer),
    world.strandNodes('pile').flatMap((n) => [...n.joint.positionMm, ...n.tip.positionMm]),
  )
  assert.throws(() => world.strandPositions('pile', new Float64Array(2)), /coordinates/)
  const r = await refinePhysics(frame, 16)
  assert.equal(frame.scene.physics!.substeps, 2)
  const peak = r.comparisons[0].peaks.fiberMm!
  assert.equal(peak.name, 'pile')
  assert.equal(peak.point, 'tip')
  assert.ok(peak.node! < 16 && peak.delta > 0)
  assert.ok(r.comparisons[2].peaks.fiberMm!.delta < peak.delta)
  await assert.rejects(refinePhysics(frame, 0), /positive/)
})
test('cloth refinement reports per vertex and contact differences are attributed to ticks', async () => {
  const fold = await refinePhysics(evaluate(foldScene()), 16)
  assert.ok(
    fold.comparisons.every((c) => c.peaks.clothMm!.delta > 0 && c.peaks.clothMm!.name === 'ribbon'),
  )
  const result = await refinePhysics(
    evaluate({ ...marble, physics: { ...marble.physics, backend: 'rapier' } }),
    120,
  )
  assert.ok(
    result.comparisons.some(
      (c) => c.contactMismatchTicks > 0 && c.firstContactMismatch?.pair.includes('marble'),
    ),
    JSON.stringify(result),
  )
})

for (const backend of ['native', 'rapier'] as const)
  test(backend + ' bending reduces brush sensitivity across both reversals', async () => {
    const scene = brushScene(backend)
    const result = await refinePhysics(evaluate(scene), 144)
    const [a, b, c] = result.comparisons.map((row) => row.peaks.fiberMm!.delta)
    assert.ok(a > b && b > c && c < 0.35, JSON.stringify(result))
    delete scene.fibers!.pile.dynamics!.bendHz
    const flexible = await refinePhysics(evaluate(scene), 144)
    assert.ok(flexible.comparisons[2].peaks.fiberMm!.delta > 10 * c)
  })

const walk = { entity: 'pip', ...demo }
const supportWatches = [
  { entity: 'pip', phase: 'begin' as const, ground: 'deck', triangles: [10, 11] },
  { entity: 'pip', phase: 'end' as const },
]
for (const backend of ['native', 'rapier']) {
  test(
    backend + ' records takeoff and landing at all resolutions without repeating a held action',
    async () => {
      const frame = evaluate({ ...course, physics: { ...course.physics, backend } })
      const result = await refinePhysics(frame, 90, undefined, { walk, supportWatches })
      const [land, jump] = result.supportResults!
      for (const level of land.levels) {
        assert.equal(level.first?.tick, 68)
        assert.equal(level.first?.triangle, 11)
      }
      assert.equal(land.firstTiming?.minSpreadSeconds, 0)
      for (const level of jump.levels) {
        assert.equal(level.first?.tick, 37)
        assert.equal(level.matchedTicks, 1)
      }
      for (const row of result.comparisons) {
        assert.equal(row.supportMismatchTicks, 0)
        assert.ok(row.peaks.walkerMm!.delta < 0.001)
      }
    },
  )
}
test('support comparison identifies the previous integration drift and rejects invalid watches', async () => {
  const pip = course.physics.bodies.pip
  const frame = evaluate({
    ...course,
    physics: {
      ...course.physics,
      bodies: {
        ...course.physics.bodies,
        pip: { ...pip, walk: { ...pip.walk, flight: 'semiImplicit' } },
      },
    },
  })
  const r = await refinePhysics(frame, 90, undefined, { walk, supportWatches })
  assert.deepEqual(r.supportResults![0].firstMismatch, { tick: 67, presentAt: [1, 2] })
  assert.deepEqual(r.comparisons[1].firstSupportMismatch, {
    tick: 67,
    name: 'pip',
    coarse: 'deck',
    fine: null,
  })
  assert.ok(r.comparisons[0].peaks.walkerMm!.delta > 0.93)
  await assert.rejects(
    refinePhysics(frame, 1, undefined, { walk: { ...walk, entity: 'star' } }),
    /walking character/,
  )
  await assert.rejects(
    refinePhysics(frame, 1, undefined, { supportWatches: [{ ...supportWatches[0], triangles: [12] }] }),
    /outside mesh/,
  )
})
