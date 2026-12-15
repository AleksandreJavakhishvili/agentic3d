import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, compareGame } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { gameComparison } from '../src/game/compare.js'
import { freeHinge } from '../src/physics/free-hinge.js'
import dial from '../examples/dial-catch.json' with { type: 'json' }
import example from '../examples/requests/hinge-drive.json' with { type: 'json' }

const request = gameComparison.parse(example)
const free = request.freeHinge!
const { hub, hand } = dial.physics.bodies
const { sweep } = dial.physics.joints
const rotor = {
  ...dial,
  game: undefined,
  parts: { ...dial.parts, hand: { ...dial.parts.hand, position: [0, 0, 4], dimensions: [6, 8, 2] } },
  physics: {
    ...dial.physics,
    backend: 'native',
    gravity: [0, 0, 0],
    bodies: { hub, hand: { ...hand, mass: 1.2 } },
    joints: {
      sweep: {
        ...sweep,
        motor: { velocity: 20, damping: 60, maxEffort: 100, predictTravel: 'exponential' },
      },
    },
  },
}
function near(a: number, b: number, tolerance = 1e-9) {
  assert.ok(Math.abs(a - b) < tolerance, a + ' vs ' + b)
}

test('torque divided by polar inertia predicts a capped rotor through a wrap', async () => {
  const r = await simulate(evaluate(rotor), 120, 120, { freeHinge: { ...free, at: -2 } })
  const ref = r.freeHinge!
  near(ref.inertiaKgMm2, 10)
  near(ref.final!.expected.speedRadS, 10)
  near(ref.final!.expected.angleRad, 5 - 2 * Math.PI)
  assert.equal(ref.expectedTick, 112)
  assert.equal(ref.actualTick, 112)
  assert.equal(ref.samples, 120)
  assert.equal(ref.firstCrossingMismatch, null)
  assert.equal(ref.firstAmbiguousTick, null)
  near(ref.peakSpeedRadS!.absoluteError, 0)
  near(ref.peakAngleRad!.absoluteError, 0, 0.0005)
})

test('off-axis hand uses parallel axis inertia and excludes the sliding rider', async () => {
  const r = await compareGame(evaluate(dial), request)
  const { original, against } = r.freeHinge!
  near(original.inertiaKgMm2, (58 ** 2 + 4 ** 2) / 12 + 18 ** 2)
  assert.equal(original.expectedTick, 111)
  assert.equal(original.actualTick, 112)
  assert.equal(against.actualTick, 111)
  assert.equal(against.firstCrossingMismatch, null)
  assert.equal(original.samples, r.original.ticks)
  assert.equal(against.samples, r.against.ticks)
  assert.ok(against.peakAngleRad!.absoluteError > 0.001)
})

test('a rule reversal continues the independent solution at the previous tick', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = evaluate({
    ...rotor,
    game: {
      ...dial.game,
      player: 'hand',
      rules: [{ on: { type: 'action' }, actions: [{ type: 'motor', joint: 'sweep', target: -20 }] }],
    },
  }).scene
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Rotor',
    scene,
  })
  const result = await studio.call('trace_game', {
    revision,
    freeHinge: free,
    stride: 120,
    inputs: [
      { x: 0, y: 0, ticks: 59 },
      { x: 0, y: 0, action: true, ticks: 1 },
      { x: 0, y: 0, ticks: 60 },
    ],
  })
  const ref = result.freeHinge!
  assert.equal(ref.changes, 1)
  near(ref.final!.expected.speedRadS, 0)
  near(ref.final!.expected.angleRad, 2.5)
  near(ref.peakSpeedRadS!.absoluteError, 0)
  const run = await studio.call('simulate', { revision, freeHinge: free, steps: 60, stride: 60 })
  near(run.freeHinge!.final!.expected.angleRad, 1.25)
  await assert.rejects(studio.call('simulate', { revision, freeHinge: { ...free, at: 4 }, steps: 5 }))
  await assert.rejects(
    studio.call('simulate', { revision, freeHinge: { ...free, joint: 'missing' }, steps: 5 }),
    /velocity hinge/,
  )
})

test('a long negative arc exposes ambiguous tick sampling without inventing a turn count', () => {
  const watch = freeHinge({ ...free, at: 2, direction: 'falling' }, 1, 1, {
    velocity: -5,
    damping: 1,
    maxEffort: 1,
  })
  const read = (angleRad: number) => ({ sweep: { angleRad, speedRadS: -5, active: true, gapMm: 0 } })
  watch.onJointMotion(1, read(0), read(2 * Math.PI - 5))
  const r = watch.report()
  assert.equal(r.firstAmbiguousTick, 1)
  assert.equal(r.expectedTick, 1)
  assert.equal(r.actualTick, null)
  assert.equal(r.firstCrossingMismatch?.tick, 1)
  near(r.peakAngleRad!.absoluteError, 0)
})

test('one pass measures a hinge and an independent linear axis', async () => {
  const frame = evaluate({
    ...rotor,
    parts: { ...rotor.parts, car: { ...rotor.parts.hand, position: [100, 0, 0] } },
    physics: {
      ...rotor.physics,
      bodies: { ...rotor.physics.bodies, car: hand },
      joints: {
        ...rotor.physics.joints,
        rail: {
          type: 'slider',
          a: 'hub',
          b: 'car',
          axis: [1, 0, 0],
          motor: { ...rotor.physics.joints.sweep.motor, velocity: 100 },
        },
      },
    },
  })
  const result = await simulate(frame, 60, 60, {
    freeHinge: free,
    freeSlider: { joint: 'rail', direction: 'rising', at: 1 },
  })
  near(result.freeHinge!.final!.expected.angleRad, 1.25)
  near(result.freeSlider!.final!.expected.travelMm, 12.5)
  assert.equal(result.freeSlider!.samples, 60)
  assert.equal(result.freeHinge!.samples, 60)
})

test('a rotated compound uses the local hinge axis and moves the center of mass', async () => {
  const frame = evaluate({
    ...rotor,
    parts: {
      ...rotor.parts,
      hand: { ...rotor.parts.hand, rotation: [90, 0, 0] },
      weight: { ...rotor.parts.hand, parent: 'hand', position: [10, 0, 0] },
    },
    physics: {
      ...rotor.physics,
      bodies: { hub, hand: { ...rotor.physics.bodies.hand, compound: { weight: 'box' } } },
    },
  })
  const result = await simulate(frame, 12, 12, { freeHinge: free })
  // World Z lies along local Y. Both boxes contribute their centroidal inertia
  // and the second also contributes 0.6 kg at 10 mm from the pivot.
  near(result.freeHinge!.inertiaKgMm2, (1.2 * (6 ** 2 + 2 ** 2)) / 12 + 0.6 * 10 ** 2)
  near(result.freeHinge!.final!.expected.speedRadS, (100 / 64) * 0.1)
})
