import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { compareGame, evaluate, openStudio } from '../src/sdk.js'
import { freeSlider } from '../src/physics/free-slider.js'
import shuttle from '../examples/return-trip.json' with { type: 'json' }
import route from '../examples/replays/return-trip.json' with { type: 'json' }

const mark = { joint: 'shuttle', direction: 'rising' as const, at: 54 }
const prediction = { predictTravel: { shuttle: 'exponential' as const } }

test('reference detects a late score and tracks all reversals without absorbing integration error', async () => {
  const frame = evaluate(shuttle)
  const r = await compareGame(frame, { ...route, freeSlider: mark, against: prediction })
  const { original, against } = r.freeSlider!
  assert.equal(original.expectedTick, 205)
  assert.equal(original.actualTick, 206)
  assert.equal(original.peakTravelMm?.tick, 230)
  assert.ok(Math.abs(original.peakTravelMm!.expected - 60.8) < 1e-10)
  assert.ok(original.peakTravelMm!.absoluteError > 0.13)
  assert.equal(against.actualTick, 205)
  assert.equal(against.changes, 4)
  assert.equal(against.samples, 893)
  assert.ok(against.peakTravelMm!.absoluteError < 1e-9)
  assert.ok(against.peakSpeedMmS!.absoluteError < 1e-9)
  assert.equal(r.against.status, 'won')
  assert.deepEqual(
    frame.scene.physics?.joints?.shuttle,
    evaluate(shuttle).scene.physics?.joints?.shuttle,
  )
})

test('sparse traces still compare every motion tick, with temporary solver settings', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: evaluate(shuttle).scene,
    label: 'Motor reference',
  })
  const query = { revision, ...route, freeSlider: mark, stride: 1100 }
  const precise = await studio.call('trace_game', {
    ...query,
    changes: { solver: prediction },
    capture: true,
  })
  assert.equal(precise.samples.length, 2)
  assert.equal(precise.freeSlider?.samples, 893)
  assert.deepEqual(precise.capture?.changes, { solver: prediction })
  const rapier = await studio.call('compare_game', {
    revision,
    ...route,
    freeSlider: mark,
    against: { backend: 'rapier' },
  })
  assert.equal(rapier.freeSlider?.against.actualTick, 205)
  assert.ok(rapier.freeSlider!.against.peakTravelMm!.absoluteError < 0.01)
  const sim = await studio.call('simulate', {
    revision,
    freeSlider: mark,
    steps: 300,
    stride: 300,
    stop: { kind: 'joint', metric: 'travelMm', ...mark },
  })
  assert.deepEqual(
    sim.frames.map((f) => f.step),
    [0, 206],
  )
  assert.equal(sim.freeSlider?.samples, 206)
  assert.equal(sim.freeSlider?.actualTick, 206)
  assert.equal(sim.freeSlider?.expectedTick, 205)
  const baseline = await studio.call('trace_game', query)
  assert.deepEqual(rapier.freeSlider?.original, baseline.freeSlider)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  await assert.rejects(
    studio.call('trace_game', { ...query, changes: { solver: { predictTravel: { ghost: true } } } }),
    /velocity motor/,
  )
  await assert.rejects(
    studio.call('trace_game', { ...query, freeSlider: { ...mark, joint: 'ghost' } }),
    /velocity slider/,
  )
  await assert.rejects(
    studio.call('compare_game', { revision, ...route, against: { ...prediction, backend: 'rapier' } }),
    /requires native/,
  )
})

test('independent capped response starts from measured motion only once', () => {
  const j = shuttle.physics.joints.shuttle
  const physics = evaluate({
    ...shuttle,
    physics: {
      ...shuttle.physics,
      bodies: { ...shuttle.physics.bodies, car: { ...shuttle.physics.bodies.car, mass: 2 } },
      joints: { shuttle: { ...j, motor: { velocity: 4, damping: 10, maxEffort: 40 } } },
    },
  }).scene.physics
  const observer = freeSlider(physics, { ...mark, at: 0.1 })
  const sample = { shuttle: { active: true, gapMm: 0, speedMmS: 0, travelMm: 0 } }
  // An immobilized body cannot pull the ideal trajectory back to zero.
  for (let tick = 1; tick <= 24; tick++) observer.onJointMotion(tick, sample, sample)
  const r = observer.report()
  assert.equal(r.expectedTick, 12)
  assert.equal(r.actualTick, null)
  // First 0.1 s at 20 mm/s² then 0.1 s at damping 10 towards 4 mm/s.
  assert.ok(Math.abs(r.peakSpeedMmS!.expected - (4 - 2 / Math.E)) < 1e-12)
  assert.ok(Math.abs(r.peakTravelMm!.expected - (0.3 + 0.2 / Math.E)) < 1e-12)
  assert.throws(
    () => observer.onJointMotion(25, sample, { shuttle: { ...sample.shuttle, active: false } }),
    /active joint/,
  )
})
