import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, tuneHinge, tuneSlider } from '../src/sdk.js'
import { hingeTuning } from '../src/physics/tune-drive.js'
import rotor from '../examples/weighted-rotor.json' with { type: 'json' }
import example from '../examples/requests/tune-hinge.json' with { type: 'json' }
import sweep from '../examples/requests/rotor-sweep.json' with { type: 'json' }
import trip from '../examples/return-trip.json' with { type: 'json' }

const request = hingeTuning.parse(example)
const scene = evaluate(rotor).scene

test('hinge proposal meets both trajectories, mechanical limits and exact replay timing', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    scene,
    label: 'Rotor',
    base: (await studio.call('inspect', {})).revision,
  })
  const result = await studio.call('tune_hinge', request)
  assert.equal(result.selected, 1)
  const [baseline, exp, rapier, fine] = result.trials
  assert.ok(baseline.cases[1].angleErrorRad > request.maxAngleRad)
  assert.deepEqual(baseline.cases[0].failures, ['angle', 'crossing'])
  assert.equal(baseline.cases[0].actualTick, 121)
  assert.deepEqual(exp.cases[0].failures, [])
  assert.equal(exp.cases[0].expectedTick, 120)
  assert.equal(exp.cases[0].actualTick, 120)
  assert.deepEqual(rapier.cases[1].failures, ['gap', 'rotation'])
  assert.equal(fine.cases[1].inertiaKgMm2, 414.5)
  assert.equal(fine.cases[1].signalComparison?.matched, true)
  assert.equal(fine.cases[1].outcome?.tick, 130)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  assert.ok(result.edit)
  assert.equal(result.edit.base, revision)
  await studio.call('edit', result.edit)
  const recheck = await studio.call('tune_hinge', {
    ...request,
    alternatives: [{ predictTravel: { spindle: 'exponential' } }],
  })
  assert.equal(recheck.selected, 0)
  assert.equal(recheck.edit, null)
  assert.equal(recheck.trials.length, 1)
  for (const [i, c] of recheck.trials[0].cases.entries()) {
    assert.equal(c.angleErrorRad, exp.cases[i].angleErrorRad)
    assert.deepEqual(c.outcome, exp.cases[i].outcome)
  }
  await assert.rejects(studio.call('edit', result.edit), /conflict/)
})

test('attachment limits activate the full assembly and reject missing links', async () => {
  const r = await tuneHinge(scene, {
    ...request,
    cases: [{ steps: 10 }],
    crossing: 'ignore',
    freeHinge: { ...request.freeHinge, attachments: undefined },
    maxGapMm: 0,
    alternatives: [{ substeps: 1 }],
  })
  assert.equal(r.selected, null)
  assert.equal(r.trials[0].cases[0].inertiaKgMm2, 414.5)
  assert.ok(r.trials[0].cases[0].failures.includes('gap'))
  await assert.rejects(
    tuneSlider(evaluate(trip).scene, {
      cases: [{ steps: 4 }],
      maxRotationRad: 0.1,
      freeSlider: { joint: 'shuttle', at: 1, direction: 'rising' },
    }),
    /at least one fixed link/,
  )
})

test('a fast rotor cannot pass by matching wrapped angle alone', async () => {
  const { shaft, beam } = rotor.physics.bodies
  const { spindle } = rotor.physics.joints
  const frame = evaluate({
    ...rotor,
    game: undefined,
    physics: {
      ...rotor.physics,
      dt: 1 / 30,
      bodies: { shaft, beam: { ...beam, angularVelocity: [0, 0, 150] } },
      joints: { spindle: { ...spindle, motor: { ...spindle.motor, velocity: 150 } } },
    },
  })
  const result = await tuneHinge(frame.scene, {
    freeHinge: request.freeHinge,
    cases: [{ steps: 1 }],
    maxAngleRad: 4,
    maxSpeedRadS: 1000,
    crossing: 'ignore',
    alternatives: [{ substeps: 8 }],
  })
  assert.equal(result.selected, null)
  for (const trial of result.trials) {
    assert.equal(trial.cases[0].firstAmbiguousTick, 1)
    assert.deepEqual(trial.cases[0].failures, ['ambiguous'])
  }
})

test('a more accurate crossing can still invalidate a previously winning input', async () => {
  const inputs = [
    { x: 0, y: 0, ticks: 47 },
    { x: 0, y: 0, ticks: 1, action: true },
    { x: 0, y: 0, ticks: 132 },
  ]
  const r = await tuneHinge(scene, {
    ...request,
    cases: [{ inputs }],
    alternatives: [{ backend: 'rapier', substeps: 8 }],
  })
  const baseline = r.trials[0].cases[0],
    candidate = r.trials[1].cases[0]
  assert.equal(baseline.actualTick, 128)
  assert.equal(baseline.outcome?.status, 'won')
  assert.equal(candidate.expectedTick, 127)
  assert.equal(candidate.actualTick, 127)
  assert.equal(candidate.outcome?.status, 'lost')
  assert.deepEqual(candidate.failures, ['signals', 'outcome', 'timing'])
  assert.equal(r.selected, null)
  assert.equal(r.changes, null)
})

test('solver tuning probes neighboring brake timings even if the primary recording still wins', async () => {
  const inputs = example.cases[1].inputs!
  const options = { ...request, alternatives: [{ backend: 'rapier' as const, substeps: 8 }] }
  const r = await tuneHinge(scene, {
    ...options,
    cases: [{ inputs, actionRange: { from: 47, through: 49 } }],
  })
  const c = r.trials[1].cases[0]
  assert.equal(c.outcome?.status, 'won')
  assert.deepEqual(c.failures, ['actionRange'])
  assert.equal(c.actionComparison?.tested, 3)
  assert.deepEqual(c.actionComparison?.lostWins, [{ from: 48, through: 48 }])
  assert.equal(c.actionComparison?.firstMismatch?.start, 48)
  assert.equal(c.actionComparison?.firstMismatch?.against.status, 'lost')
  assert.equal(c.actionComparison?.firstMismatch?.signalComparison?.matched, false)
  assert.equal(r.selected, null)
  assert.equal(r.changes, null)
  const safe = await tuneHinge(scene, {
    ...options,
    cases: [{ inputs, actionRange: { from: 46, through: 47 } }],
  })
  assert.equal(safe.selected, 1)
  assert.equal(safe.trials[1].cases[0].actionComparison?.matched, true)
})

test('a retimed win can violate a motor speed bound without changing any gameplay signal', async () => {
  const config = hingeTuning.parse(sweep)
  const r = await tuneHinge(scene, config)
  assert.equal(r.selected, null)
  const base = r.trials[0].cases[0]
  assert.ok(base.motionSweep!.peaks.angleErrorRad.value > config.maxAngleRad)
  const trial = r.trials[1].cases[0]
  assert.ok(trial.speedErrorRadS < config.maxSpeedRadS)
  assert.deepEqual(trial.failures, ['actionRange'])
  const comparison = trial.actionComparison!
  assert.deepEqual(comparison.lostWins, [])
  assert.deepEqual(comparison.gainedWins, [])
  assert.equal(comparison.firstMismatch?.start, 39)
  assert.deepEqual(comparison.firstMismatch?.failures, ['speed'])
  assert.equal(comparison.firstMismatch?.signalComparison?.matched, true)
  const aggregate = trial.motionSweep!
  assert.deepEqual(aggregate.failedStarts.speed, [{ from: 39, through: 40 }])
  assert.equal(aggregate.peaks.speedErrorRadS.start, 40)
  assert.equal(aggregate.peaks.speedErrorRadS.tick, 129)
  assert.ok(aggregate.peaks.speedErrorRadS.value > config.maxSpeedRadS)
  assert.ok(aggregate.peaks.gapMm.joint)
  assert.ok(comparison.replay)
  const explicit = await tuneHinge(scene, { ...config, cases: [comparison.replay] })
  assert.deepEqual(explicit.trials[1].cases[0].failures, ['speed'])
  const loose = await tuneHinge(scene, { ...config, maxSpeedRadS: 0.001 })
  assert.equal(loose.selected, 1)
  assert.deepEqual(loose.trials[1].cases[0].motionSweep?.failedStarts, {})
})

test('coupled native projection preserves rotor speed across the full brake sweep', async () => {
  const result = await tuneHinge(scene, {
    ...hingeTuning.parse(sweep),
    alternatives: [{ predictTravel: { spindle: 'exponential' } }],
  })
  assert.equal(result.selected, 1)
  for (const trial of result.trials) {
    const c = trial.cases[0]
    assert.ok(c.speedErrorRadS < 1e-5)
    assert.ok(c.motionSweep!.peaks.speedErrorRadS.value < 1e-5)
  }
  const improved = result.trials[1].cases[0]
  assert.ok(improved.motionSweep!.peaks.angleErrorRad.value < 1e-5)
  assert.deepEqual(improved.motionSweep!.failedStarts, {})
  assert.equal(improved.actionComparison?.matched, true)
})
