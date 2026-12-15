import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, compareGame, openStudio } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import trip from '../examples/return-trip.json' with { type: 'json' }
import { freeSlider } from '../src/physics/free-slider.js'

const watch = { joint: 'shuttle', at: 6.02, direction: 'rising', loads: 'scheduled' } as const
const { physics } = trip
const joint = physics.joints.shuttle
const motor = { ...joint.motor, predictTravel: 'exponential' }
const joints = { shuttle: { ...joint, limits: undefined, motor } }
const frame = evaluate({
  ...trip,
  physics: {
    ...physics,
    joints,
    forces: [{ target: 'car', newtons: [-1.2, 0, 0], start: 1, end: 120 }],
    impulses: [{ target: 'car', vector: [12, 0, 0], step: 121 }],
  },
})
function near(a: number, b: number, eps = 1e-9) {
  assert.ok(Math.abs(a - b) < eps, a + ' vs ' + b)
}
test('an impulse on force release starts a new predicted segment even at sparse stride', async () => {
  const r = await simulate(frame, 180, 180, { freeSlider: watch })
  const ref = r.freeSlider!
  assert.equal(ref.loadChanges, 2)
  assert.equal(ref.impulseTicks, 1)
  assert.equal(ref.expectedTick, 63)
  assert.equal(ref.actualTick, 63)
  // Terminal speed 12 for 1s, then 24 just after the impulse, approaching 32.
  near(ref.final!.expected.travelMm, 12 - 12 / 60 + 16 - 8 / 60)
  near(ref.final!.expected.speedMmS, 32)
  near(ref.peakTravelMm!.absoluteError, 0)
  near(ref.peakSpeedMmS!.absoluteError, 0)
  const unloaded = await simulate(frame, 180, 180, {
    freeSlider: { joint: 'shuttle', direction: 'rising', at: 6.02 },
  })
  assert.ok(unloaded.freeSlider!.peakTravelMm!.absoluteError > 19)
})
test('a threshold straddle preserves both positions without relaxing the comparison', () => {
  const monitor = freeSlider(frame.scene.physics, { ...watch, at: 6 }, frame.model)
  let last = 0
  for (let i = 1; i <= 63; i++) {
    const sample = (travelMm: number) => ({ shuttle: { active: true, gapMm: 0, speedMmS: 0, travelMm } })
    const current = i === 62 ? 6 - 1e-13 : 12 * (i / 120 + Math.expm1(-i / 2) / 60)
    monitor.onJointMotion(i, sample(last), sample(current))
    last = current
  }
  const r = monitor.report()
  assert.equal(r.expectedTick, 62)
  assert.equal(r.actualTick, 63)
  assert.equal(r.firstCrossingMismatch?.tick, 62)
  assert.ok(r.firstCrossingMismatch!.actual.afterMm < 6)
  assert.ok(r.firstCrossingMismatch!.expected.afterMm >= 6)
})
test('gravity and local and world forces project onto a rotated rail with overlapping schedules', async () => {
  const input = evaluate({
    ...trip,
    parts: {
      ...trip.parts,
      rail: { ...trip.parts.rail, rotation: [0, 0, 90] },
      car: { ...trip.parts.car, rotation: [0, 0, -90] },
    },
    physics: {
      ...physics,
      joints,
      gravity: [0, -60, 0],
      forces: [
        { target: 'car', space: 'local', newtons: [0.6, 0, 0], start: 1, end: 60 },
        { target: 'car', newtons: [0, 0.3, 0], start: 31, end: 90 },
      ],
    },
  })
  const r = (await simulate(input, 120, 120, { freeSlider: watch })).freeSlider!
  assert.equal(r.loadChanges, 4)
  // Integral of v over one second from v' = a(t) + 60(32-v).
  near(r.final!.expected.travelMm, 32 + (-60 - 300 + 150 - r.final!.expected.speedMmS) / 60)
  near(r.peakTravelMm!.absoluteError, 0)
  near(r.peakSpeedMmS!.absoluteError, 0)
})
test('rule forces and impulses start after the triggering step, including a simultaneous reversal', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = evaluate({
    ...trip,
    physics: { ...physics, joints },
    game: {
      ...trip.game,
      rules: [
        {
          on: { type: 'action' },
          actions: [
            { type: 'motor', joint: 'shuttle', target: -32 },
            { type: 'force', target: 'car', newtons: [0.6, 0, 0], ticks: 20 },
            { type: 'impulse', target: 'car', vector: [-4, 0, 0] },
          ],
        },
      ],
    },
  }).scene
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Loaded',
    scene,
  })
  const inputs = [
    { x: 0, y: 0, ticks: 60 },
    { x: 0, y: 0, ticks: 60, action: true },
  ]
  const trace = await studio.call('trace_game', { revision, inputs, freeSlider: watch, stride: 120 })
  const ref = trace.freeSlider!
  assert.equal(ref.changes, 1)
  assert.equal(ref.loadChanges, 2)
  assert.equal(ref.impulseTicks, 1)
  near(ref.peakSpeedMmS!.absoluteError, 0)
  near(ref.peakTravelMm!.absoluteError, 0)
  const other = await compareGame(evaluate(scene), {
    inputs,
    freeSlider: watch,
    against: { substeps: 4 },
  })
  assert.deepEqual(other.freeSlider?.original, ref)
  near(other.freeSlider!.against.peakTravelMm!.absoluteError, 0)
})

for (const sign of [1, -1]) {
  test('a load stronger than the drive passes through both effort limits, sign ' + sign, async () => {
    const input = evaluate({
      ...trip,
      physics: {
        ...physics,
        gravity: [60 * sign, 0, 0],
        joints: {
          shuttle: {
            ...joint,
            limits: undefined,
            motor: { velocity: 4 * sign, damping: 10, maxEffort: 20, predictTravel: 'exponential' },
          },
        },
      },
    })
    const r = (
      await simulate(input, 24, 24, {
        freeSlider: { ...watch, direction: sign > 0 ? 'rising' : 'falling', at: 0.5 * sign },
      })
    ).freeSlider!
    // The motor helps until speed 2, then approaches 10 exponentially.
    // At speed 6 it can only brake at 20 against the imposed 60.
    const middle = Math.log(2) / 10
    const tail = 0.2 - 0.025 - middle
    near(r.final!.expected.speedMmS, sign * (6 + 40 * tail))
    near(r.final!.expected.travelMm, sign * (0.025 + 10 * middle - 0.4 + 6 * tail + 20 * tail ** 2))
    near(r.peakTravelMm!.absoluteError, 0)
    near(r.peakSpeedMmS!.absoluteError, 0)
    assert.equal(r.actualTick, r.expectedTick)
  })
}
