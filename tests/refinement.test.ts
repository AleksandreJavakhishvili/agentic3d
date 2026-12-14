import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { brushScene } from '../examples/brush.js'
import { foldScene } from '../examples/fold.js'
import { evaluate, refinePhysics, openPhysics } from '../src/sdk.js'
import marble from '../examples/physics.json' with { type: 'json' }

test('fiber refinement reports the worst moving node and preserves authored settings', async (t) => {
  const scene = brushScene()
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
