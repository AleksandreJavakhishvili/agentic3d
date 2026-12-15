import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, sceneSchema } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import base from '../examples/physics.json' with { type: 'json' }

import rebound from '../examples/rebound.json' with { type: 'json' }
const scene = sceneSchema.parse(rebound)
const ballistic = {
  body: 'marble',
  toleranceMm: 1e-6,
  plane: { normal: [0, 0, 2] as [number, number, number], centerOffsetMm: 6, restitution: 0.8 },
}

test('ballistic reference checks unsaved ticks and reports the first drift across simulation and game replay', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'rebound',
    scene,
  })
  const sim = await studio.call('simulate', { revision, steps: 240, stride: 240, ballistic })
  assert.equal(sim.frames.length, 2)
  assert.equal(sim.ballistic!.count, 241)
  assert.ok(sim.ballistic!.passed, JSON.stringify(sim.ballistic))
  assert.equal(sim.ballistic!.firstMismatch, null)
  const wrong = { ...ballistic, plane: { ...ballistic.plane, restitution: 0.1 } }
  const bad = await studio.call('simulate', { revision, steps: 240, stride: 240, ballistic: wrong })
  assert.deepEqual(bad.frames, sim.frames)
  assert.equal(bad.ballistic!.passed, false)
  assert.equal(bad.ballistic!.firstMismatch!.tick, 12)
  assert.ok(bad.ballistic!.peak.errorMm > bad.ballistic!.rmsMm)
  const trace = await studio.call('trace_game', {
    revision,
    inputs: [{ ticks: 120, x: 0, y: 0 }],
    stride: 120,
    ballistic: wrong,
  })
  const stopped = await studio.call('simulate', {
    revision,
    steps: 120,
    stride: 120,
    ballistic: wrong,
    stop: { kind: 'contact', phase: 'begin', pair: ['marble', 'tray'] },
  })
  assert.equal(trace.ballistic!.count, 13)
  assert.deepEqual(trace.ballistic, stopped.ballistic)
})

test('free flight, tick zero, Rapier and invalid ballistic requests', async () => {
  const frame = evaluate(scene)
  const free = { body: 'marble', toleranceMm: 1e-6 }
  const zero = (await simulate(frame, 0, 1, { ballistic: free })).ballistic!
  assert.equal(zero.count, 1)
  assert.equal(zero.peak.errorMm, 0)
  assert.ok((await simulate(frame, 11, 10, { ballistic: free })).ballistic!.passed)
  assert.equal((await simulate(frame, 20, 20, { ballistic: free })).ballistic!.firstMismatch!.tick, 12)
  const other = evaluate(base)
  assert.equal((await simulate(other, 10, 10, { ballistic: free })).ballistic!.count, 11)
  await assert.rejects(simulate(frame, 1, 1, { ballistic: { ...free, body: 'tray' } }), /dynamic body/)
  for (const plane of [
    { ...ballistic.plane, centerOffsetMm: 51 },
    { ...ballistic.plane, normal: [0, 0, 0] as const },
    { ...ballistic.plane, normal: [1, 0, 0] as const },
  ])
    await assert.rejects(
      simulate(frame, 1, 1, {
        ballistic: { ...ballistic, plane: { ...plane, normal: [...plane.normal] } },
      }),
      /Invalid ballistic/,
    )
})

test('replay agreement is separate from ballistic error over common ticks', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'compare',
    scene,
  })
  const inputs = [{ ticks: 120, x: 0, y: 0 }]
  const repeated = await studio.call('compare_game', {
    revision,
    inputs,
    against: {},
    ballistic: { body: 'marble', toleranceMm: 1e-6 },
  })
  assert.equal(repeated.matched, true)
  assert.equal(repeated.ballistic!.original.passed, false)
  assert.deepEqual(repeated.ballistic!.original, repeated.ballistic!.against)
  const compared = await studio.call('compare_game', {
    revision,
    inputs,
    against: { backend: 'rapier', contactTiming: null },
    ballistic,
  })
  assert.equal(compared.comparedTicks, 12)
  assert.equal(compared.ballistic!.original.count, 13)
  assert.equal(compared.ballistic!.against.count, 13)
  assert.equal(compared.ballistic!.original.passed, true)
  assert.equal(compared.ballistic!.against.passed, false)
  assert.equal(compared.against.status, 'won')
  assert.equal(compared.original.status, 'won')
  const refine = await studio.call('refine_physics', {
    revision,
    steps: 240,
    ballistic,
    changes: { solver: { contactTiming: null } },
  })
  assert.deepEqual(
    refine.ballistic!.levels.map((l) => l.substeps),
    [1, 2, 4, 8],
  )
  assert.equal(refine.ballistic!.minimumPassingSubsteps, null)
  const pass = await studio.call('refine_physics', { revision, steps: 240, ballistic })
  assert.equal(pass.ballistic!.minimumPassingSubsteps, 1)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('trajectory tuning proposes a reproducible solver edit and rejects stale edits', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'discrete',
    scene: sceneSchema.parse({ ...scene, physics: { ...scene.physics, contactTiming: undefined } }),
  })
  const request = { steps: 240, watches: [ballistic] }
  const result = await studio.call('tune_ballistic', request)
  assert.equal(result.trials.length, 12)
  assert.equal(result.trials[0].passed, false)
  assert.equal(result.selected, 1)
  assert.equal(result.trials[1].contactTiming, 'entry')
  assert.equal(result.trials[1].substeps, 1)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  assert.ok(result.edit)
  assert.equal(result.edit.base, revision)
  await studio.call('edit', result.edit)
  const check = await studio.call('tune_ballistic', {
    ...request,
    alternatives: [{ backend: 'rapier' }, { backend: 'rapier', contactTiming: null }],
  })
  assert.equal(check.selected, 0)
  assert.equal(check.edit, null)
  assert.deepEqual(check.trials[0].checks, result.trials[1].checks)
  assert.match(check.trials[1].error!, /contactTiming requires native/)
  assert.equal(check.trials[2].error, undefined)
  await assert.rejects(studio.call('edit', result.edit), /conflict/)
  const bad = await studio.call('tune_ballistic', {
    steps: 240,
    watches: [{ body: 'marble', toleranceMm: 0.1 }],
    alternatives: [{ substeps: 2 }],
  })
  assert.equal(bad.selected, null)
  assert.equal(bad.edit, null)
  await assert.rejects(
    studio.call('tune_ballistic', { ...request, watches: [ballistic, ballistic] }),
    /Duplicate/,
  )
})
