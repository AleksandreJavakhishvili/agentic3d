import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openStudio, timeAction, tuneHinge, tuneSlider } from '../src/sdk.js'
import { hingeTuning, sliderTuning } from '../src/physics/tune-drive.js'
import rotor from '../examples/weighted-rotor.json' with { type: 'json' }
import payloads from '../examples/requests/rotor-payloads.json' with { type: 'json' }
import windowRequest from '../examples/requests/rotor-window.json' with { type: 'json' }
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

test('a matching loss fails an explicit win requirement including retimed controls', async () => {
  const cases = [
    { inputs: windowRequest.inputs, requireWin: true },
    {
      inputs: payloads.cases[0].inputs!,
      requireWin: true,
      actionRange: { from: 10, through: 11, includeReplay: true },
    },
  ]
  const opts = { ...config, crossing: 'ignore' as const, maxSignalShift: 2, maxTickShift: 2 }
  const result = await tuneHinge(scene, { ...opts, cases })
  assert.equal(result.selected, null)
  assert.equal(result.changes, null)
  for (const trial of result.trials) {
    const [loss, win] = trial.cases
    assert.equal(loss.outcome?.status, 'lost')
    assert.ok(loss.failures.includes('win'))
    assert.equal(win.outcome?.status, 'won')
    assert.ok(win.failures.includes('actionRange'))
    assert.deepEqual(win.actionComparison?.missedWins, [{ from: 10, through: 11 }])
    assert.deepEqual(win.actionComparison?.lostWins, [])
    assert.deepEqual(win.actionComparison?.firstMismatch?.failures, ['win'])
  }
  const replay = result.trials[1].cases[1].actionComparison!.replay!
  assert.equal(replay.requireWin, true)
  const checked = await tuneHinge(scene, { ...opts, cases: [replay] })
  assert.deepEqual(checked.trials[1].cases[0].failures, ['win'])
  const legacy = await tuneHinge(scene, {
    ...opts,
    cases: cases.map((c) => ({ ...c, requireWin: false })),
  })
  assert.equal(legacy.selected, 1)
})

test('a shared brake window excludes wins that only work at the authored mass', async () => {
  const frame = evaluate(rotor)
  const result = await timeAction(frame, { ...windowRequest, from: 27, through: 29 })
  assert.deepEqual(result.shared, [{ from: 28, through: 29 }])
  assert.deepEqual(
    result.levels.map((l) => l.massesKg),
    [undefined, ...windowRequest.payloads],
  )
  assert.deepEqual(
    result.levels.map((l) => l.successful[0].from),
    [27, 27, 28],
  )
  assert.ok(result.levels.every((l) => l.selected?.status === 'won' && l.baseline.status === 'lost'))
  assert.equal(result.selected, 28)
  assert.ok(result.replay)
  await assert.rejects(timeAction(frame, { ...windowRequest, payloads: [{ shaft: 2 }] }), /dynamic body/)
  await assert.rejects(
    timeAction(frame, { ...windowRequest, inputs: [{ x: 0, y: 0, ticks: 600 }], through: 160 }),
    /240000/,
  )
})

test('a short slider replay cannot satisfy a win check or a multi-solver payload search', async () => {
  const frame = evaluate(trip)
  const inputs = [{ x: 0, y: 0, ticks: 8 }]
  const study = await timeAction(frame, {
    inputs,
    from: 2,
    through: 3,
    backends: ['native', 'rapier'],
    substeps: [2, 4],
    payloads: [{ car: 2 }],
  })
  assert.equal(study.selected, null)
  assert.equal(study.replay, null)
  const levels = new Set(
    study.levels.map((l) => [l.backend, l.substeps, l.massesKg?.car ?? 1].join('/')),
  )
  for (const backend of ['native', 'rapier'])
    for (const count of [2, 4])
      for (const mass of [1, 2]) assert.ok(levels.has([backend, count, mass].join('/')))
  const result = await tuneSlider(frame.scene, {
    ...sliderTuning.parse(rail),
    alternatives: [{ predictTravel: { shuttle: 'exponential' } }],
    cases: [{ inputs, requireWin: true, massesKg: { car: 2 } }],
  })
  assert.equal(result.selected, null)
  for (const trial of result.trials) {
    assert.equal(trial.cases[0].outcome?.status, 'playing')
    assert.ok(trial.cases[0].failures.includes('win'))
  }
})

test('baseline win audits count in the replay budget even without a motion sweep', async () => {
  // 200 starts * (two comparison runs + one baseline) + two primary replays.
  await assert.rejects(
    tuneHinge(scene, {
      ...config,
      cases: [
        {
          inputs: [{ x: 0, y: 0, ticks: 400 }],
          requireWin: true,
          actionRange: { from: 1, through: 200 },
        },
      ],
    }),
    /240000/,
  )
})

test('a win before the retimed press cannot certify delivery of that action', async () => {
  const frame = evaluate({
    ...rotor,
    game: {
      ...rotor.game,
      rules: [{ on: { type: 'timer', ticks: 2 }, actions: [{ type: 'score', amount: 2 }] }],
    },
  })
  const result = await tuneHinge(frame.scene, {
    ...config,
    crossing: 'ignore',
    cases: [
      {
        inputs: [{ x: 0, y: 0, ticks: 4 }],
        actionRange: { from: 1, through: 4 },
        requireWin: true,
      },
    ],
  })
  assert.equal(result.selected, null)
  for (const trial of result.trials) {
    const c = trial.cases[0]
    assert.equal(c.outcome?.status, 'won')
    assert.deepEqual(c.actionComparison?.missedWins, [{ from: 3, through: 4 }])
    assert.deepEqual(c.actionComparison?.firstMismatch?.failures, ['unreached'])
  }
})
