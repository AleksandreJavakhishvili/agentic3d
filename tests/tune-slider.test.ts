import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, tuneSlider } from '../src/sdk.js'
import { sliderTuning } from '../src/physics/tune-drive.js'
import trip from '../examples/return-trip.json' with { type: 'json' }
import example from '../examples/requests/tune-slider.json' with { type: 'json' }
import replay from '../examples/replays/return-trip.json' with { type: 'json' }

const scene = evaluate(trip).scene
const request = sliderTuning.parse(example)
const exponential = { predictTravel: { shuttle: 'exponential' } } as const

test('a measured patch is revision pinned, reproducible and optional', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene,
    label: 'Rail',
  })
  const report = await studio.call('tune_slider', request)
  assert.equal(report.selected, 1)
  assert.equal(report.trials.length, 3)
  assert.equal(report.trials[0].cases[0].actualTick, 79)
  const [load, game] = report.trials[1].cases
  assert.equal(load.actualTick, 63)
  assert.ok(load.travelErrorMm < 1e-9)
  assert.deepEqual(game.outcome, { tick: 893, score: 4, status: 'won' })
  assert.equal((await studio.call('inspect', {})).revision, revision)
  assert.ok(report.edit)
  assert.equal(report.edit.base, revision)
  await studio.call('edit', report.edit)
  const after = await studio.call('tune_slider', request)
  assert.deepEqual(after.trials[0].cases, report.trials[1].cases)
  assert.equal(after.selected, 0)
  assert.equal(after.edit, null)
  await assert.rejects(studio.call('edit', report.edit), /conflict/)
})

test('a replay ending on the original winning tick rules out an otherwise accurate setting', async () => {
  const inputs = structuredClone(replay.inputs)
  inputs.at(-1)!.ticks = 221
  const r = await tuneSlider(scene, { ...request, cases: [{ inputs }], alternatives: [exponential] })
  assert.equal(r.trials[0].cases[0].outcome?.status, 'won')
  assert.deepEqual(r.trials[1].cases[0].failures, ['outcome'])
  assert.equal(r.selected, null)
  assert.equal(r.changes, null)
})

test('unsupported trials stay visible and fewer passing substeps win', async () => {
  const before = structuredClone(scene)
  const r = await tuneSlider(scene, {
    ...request,
    cases: [request.cases[0]],
    alternatives: [{ ...exponential, backend: 'rapier' }, exponential, { ...exponential, substeps: 1 }],
  })
  assert.match(r.trials[1].error!, /native/)
  assert.equal(r.selected, 3)
  assert.equal(r.changes?.solver.substeps, 1)
  assert.deepEqual(scene, before)
})

test('require a crossing and reject empty or oversized runs', async () => {
  const r = await tuneSlider(scene, {
    ...request,
    cases: [{ steps: 1 }],
    alternatives: [exponential],
    crossing: 'required',
  })
  assert.equal(r.selected, null)
  assert.deepEqual(r.trials[1].cases[0].failures, ['unreached'])
  await assert.rejects(tuneSlider(scene, { ...request, cases: [{ inputs: [] }] }), /Empty/)
  await assert.rejects(
    tuneSlider(scene, { ...request, cases: Array(8).fill({ steps: 12000 }) }),
    /240000/,
  )
})

test('agents can bound replay timing independently of score and status', async () => {
  const config = { ...request, cases: [replay], alternatives: [exponential] }
  const strict = await tuneSlider(scene, { ...config, maxTickShift: 0 })
  assert.equal(strict.selected, null)
  assert.deepEqual(strict.trials[1].cases[0].failures, ['timing'])
  assert.equal((await tuneSlider(scene, { ...config, maxTickShift: 1 })).selected, 1)
})

test('one tick finish drift can hide larger shifts in intermediate signals', async () => {
  const config = { ...request, cases: [replay], alternatives: [exponential], maxTickShift: 1 }
  const strict = await tuneSlider(scene, { ...config, maxSignalShift: 2 })
  assert.equal(strict.selected, null)
  const c = strict.trials[1].cases[0]
  assert.deepEqual(c.failures, ['signals'])
  assert.equal(c.signalComparison?.originalCount, 21)
  assert.equal(c.signalComparison?.peakShift, 3)
  assert.equal(c.signalComparison?.firstMismatch?.reason, 'timing')
  assert.ok(c.signalComparison?.peak)
  const relaxed = await tuneSlider(scene, { ...config, maxSignalShift: 3 })
  assert.equal(relaxed.selected, 1)
  assert.equal(relaxed.trials[1].cases[0].signalComparison?.matched, true)
})

test('retimed recordings use the same signal limits and count both worlds in the tuning budget', async () => {
  const timing = { from: 670, through: 672, press: 2 }
  const r = await tuneSlider(scene, {
    ...request,
    cases: [{ ...replay, actionRange: timing }],
    alternatives: [exponential],
    maxSignalShift: 0,
  })
  const range = r.trials[1].cases[0].actionComparison!
  assert.equal(range.tested, 3)
  assert.deepEqual(range.lostWins, [])
  assert.deepEqual(range.firstMismatch?.failures, ['signals'])
  assert.equal(r.selected, null)
  await assert.rejects(
    tuneSlider(scene, {
      ...request,
      cases: [{ ...replay, actionRange: { ...timing, through: 789 } }],
      alternatives: [exponential],
    }),
    /240000/,
  )
})

test('sweeping slider reversals checks the current solver and charges its extra runs', async () => {
  const actionRange = { from: 670, through: 672, press: 2, checkMotion: true }
  const opts = { ...request, alternatives: [exponential], cases: [{ ...replay, actionRange }] }
  const result = await tuneSlider(scene, opts)
  assert.equal(result.selected, 1)
  const base = result.trials[0].cases[0]
  assert.deepEqual(base.motionSweep?.failedStarts.travel, [{ from: 670, through: 672 }])
  const c = result.trials[1].cases[0]
  assert.ok(c.motionSweep!.peaks.travelErrorMm.value < 1e-9)
  assert.ok(c.motionSweep!.samples > 2500)
  assert.equal(c.actionComparison?.matched, true)
  // 1071 ticks times (two primary runs plus three runs for each of 75 starts).
  await assert.rejects(
    tuneSlider(scene, {
      ...opts,
      cases: [{ ...replay, actionRange: { ...actionRange, through: 744 } }],
    }),
    /240000/,
  )
})
