import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, sceneSchema } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import stress from '../examples/contact-stress.json' with { type: 'json' }

const stop = { kind: 'violation' } as const
const inputs = [{ x: 0, y: 0, ticks: 12 }]
test('simulation and sandbox stop on the same failed subdivision and capture the completed tick', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: 1,
    label: 'Contact stress',
    scene: sceneSchema.parse(stress),
  })
  const args = { revision, steps: 12, stride: 12, observe: ['left', 'middle'] }
  const run = await studio.call('simulate', { ...args, stop, profile: true, capture: true })
  const hit = run.breakpoint
  assert.ok(hit?.kind === 'violation')
  assert.deepEqual([hit.tick, hit.substep, hit.subdivision], [3, 2, 2])
  assert.deepEqual(hit.pair, ['left', 'middle'])
  assert.equal(hit.metric, 'normalSpeed')
  assert.ok(hit.error! > hit.tolerance!)
  assert.ok(run.profile!.diagnostics!.velocityLimitHits > 0)
  assert.deepEqual(run.impactAudit, run.profile!.diagnostics!.impacts)
  assert.equal(run.capture!.simulation.tick, hit.tick)
  assert.equal(run.capture!.revision, revision)
  assert.deepEqual(
    run.frames.map((f) => f.step),
    [0, 3],
  )
  const full = await studio.call('simulate', { ...args, stride: 1 })
  assert.equal(full.impactAudit, undefined)
  assert.deepEqual(run.frames.at(-1), full.frames[hit.tick])
  const trace = await studio.call('trace_game', {
    revision,
    inputs,
    stop,
    stride: 12,
    observe: args.observe,
  })
  assert.deepEqual(trace.breakpoint, hit)
  assert.deepEqual(trace.impactAudit, run.impactAudit)
  assert.deepEqual(
    trace.samples.map((f) => f.tick),
    [0, 3],
  )
  assert.deepEqual(trace.samples.at(-1)!.motion, run.frames.at(-1)!.motion)
  await assert.rejects(
    studio.call('simulate', { ...args, stop, backend: 'rapier' }),
    /require native physics/,
  )
  const rapier = await studio.call('replace', {
    base: revision,
    label: 'Rapier',
    scene: sceneSchema.parse({ ...stress, physics: { ...stress.physics, backend: 'rapier' } }),
  })
  await assert.rejects(
    studio.call('trace_game', { revision: rapier.revision, inputs, stop }),
    /require native physics/,
  )
})

test('coupled frictionless impacts converge to the simultaneous elastic solution', async () => {
  for (const count of [4, 8, 16, 32]) {
    const keys = Array.from({ length: count }, (_, i) => 'ball' + i)
    const parts = Object.fromEntries(
      keys.map((k, i) => [k, { ...stress.parts.left, position: [i ? i * 2 : -3, 0, 0] }]),
    )
    const bodies = Object.fromEntries(
      keys.map((k, i) => [k, i ? stress.physics.bodies.right : stress.physics.bodies.left]),
    )
    const frame = evaluate({ ...stress, game: undefined, parts, physics: { ...stress.physics, bodies } })
    const run = await simulate(frame, 6, 6, { stop, observe: keys })
    assert.equal(run.breakpoint, null)
    assert.equal(run.impactAudit!.violations, 0)
    assert.ok(run.impactAudit!.coupled > 0)
    assert.equal(run.frames.at(-1)!.step, 6)
    const end = run.frames.at(-1)!.motion!
    // First contact separates at 120 mm/s, all followers have equal
    // velocity, and total momentum stays 120 kg mm/s.
    for (const [i, key] of keys.entries()) {
      const expected = 240 / count - (i === 0 ? 120 : 0)
      assert.ok(Math.abs(end[key].velocityMmS[0] - expected) < 1e-7)
    }
  }
})
