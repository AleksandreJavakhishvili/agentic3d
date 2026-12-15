import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openStudio, tuneHinge, tuneSlider } from '../src/sdk.js'
import { hingeTuning, sliderTuning } from '../src/physics/tune-drive.js'
import rotor from '../examples/weighted-rotor.json' with { type: 'json' }
import payloads from '../examples/requests/rotor-payloads.json' with { type: 'json' }
import trip from '../examples/return-trip.json' with { type: 'json' }
import rail from '../examples/requests/tune-slider.json' with { type: 'json' }

const scene = evaluate(rotor).scene
const config = hingeTuning.parse(payloads)
test('one solver patch covers multiple masses and retimed inputs without persisting payloads', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    scene,
    label: 'Payloads',
    base: (await studio.call('inspect', {})).revision,
  })
  const result = await studio.call('tune_hinge', config)
  assert.equal(result.selected, 1)
  assert.ok(result.edit)
  assert.deepEqual(result.edit.changes, { solver: config.alternatives![0] })
  const [baseline, selected] = result.trials
  assert.deepEqual(
    selected.cases.map((c) => c.inertiaKgMm2),
    [414.5, 426.5, 1614.5],
  )
  assert.deepEqual(
    selected.cases.map((c) => c.actualTick),
    [130, 132, 237],
  )
  const heavy = selected.cases[1]
  assert.equal(heavy.actionComparison?.matched, true)
  assert.equal(heavy.actionComparison?.tested, 3)
  assert.equal(heavy.outcome?.status, 'won')
  const mismatch = baseline.cases[1].actionComparison!
  assert.ok(mismatch.replay)
  const replay = hingeTuning.parse({ ...config, cases: [mismatch.replay] })
  const repeated = await tuneHinge(scene, replay)
  const first = repeated.trials[0].cases[0]
  assert.equal(first.inertiaKgMm2, 426.5)
  assert.equal(first.outcome?.tick, mismatch.firstMismatch?.original.ticks)
  assert.deepEqual(first.failures, mismatch.firstMismatch?.failures)

  const { revision: updated } = await studio.call('edit', result.edit)
  const changes = { massesKg: heavy.massesKg }
  const inputs = payloads.cases[1].inputs!
  const trace = await studio.call('trace_game', { revision: updated, changes, inputs, capture: true })
  assert.equal(trace.capture?.replay.tick, 132)
  assert.deepEqual(trace.capture?.changes, changes)
  const normal = await studio.call('trace_game', { inputs, capture: true })
  assert.equal(normal.capture?.replay.tick, 130)
  const stale = await studio.call('review_edit', { base: revision, changes })
  assert.deepEqual(stale.conflicts, ['/physics'])
  if (process.env.TEST_CHROME) {
    const { verifyOfflinePlayback } = await import('./offline-win.js')
    const { html } = await studio.call('package_game', { changes, replay: { inputs } })
    await verifyOfflinePlayback(t, html)
  }
  assert.equal((await studio.call('inspect', {})).revision, updated)
})

test('slider load schedules use the temporary mass and reject invalid overrides', async () => {
  const original = evaluate(trip).scene
  const before = structuredClone(original)
  const opts = sliderTuning.parse(rail)
  const load = opts.cases[0]
  const result = await tuneSlider(original, {
    ...opts,
    cases: [load, { ...load, massesKg: { car: 2 } }],
    alternatives: [{ predictTravel: { shuttle: 'exponential' } }],
  })
  const [light, heavy] = result.trials[1].cases
  assert.equal(light.massKg, 1)
  assert.equal(heavy.massKg, 2)
  assert.ok(light.travelErrorMm < 1e-8)
  assert.notEqual(light.expectedTick, heavy.expectedTick)
  assert.ok(heavy.travelErrorMm < 1e-8)
  const invalid: Record<string, number>[] = [{ rail: 1 }, { missing: 1 }, { car: 0 }, { car: -1 }]
  for (const massesKg of invalid)
    await assert.rejects(tuneSlider(original, { ...opts, cases: [{ ...load, massesKg }] }))
  assert.deepEqual(original, before)
})
