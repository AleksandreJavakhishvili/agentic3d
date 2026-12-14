import './isolated.js'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import graze from '../examples/glancing.json' with { type: 'json' }
import { sceneSchema, openStudio } from '../src/sdk.js'

type Velocity = [vx: number, vz: number, wy: number]
function impact(id: string, before: Velocity, after: Velocity) {
  return { id, before, after }
}

// At the bottom of the sphere u = vx - R wy. With I = 2mR²/5, a tangential
// impulse per mass q changes wy by -5q/(2R) and u by 7q/2. Sticking needs
// q = -2u/7, limited here by mu = 1/4 times the normal speed change (e = 3/5).
// Both centers move right, but pre-spin reverses the second contact's slip.
const forward = impact('forward', [150, -100, -5], [110, 60, 5])
const reverse = impact('reverse', [40, -100, 24], [80, 60, 14])
const stick = impact('stick', [100, -100, 3], [80, 60, 8])
const reverseStick = impact('reverse-stick', [8, -100, 12], [40, 60, 4])
const fit = [forward, reverse, stick, reverseStick]
const fast = impact('fast', [100, -200, 50], [180, 120, 30])
const slow = impact('slow', [15, -50, -2], [5, 30, 0.5])

type Impact = ReturnType<typeof impact>
function calibration(t: TestContext) {
  const studio = openStudio()
  t.after(() => studio.close())
  return (fit: Impact[], holdout: Impact[]) =>
    studio.call('calibrate_impact', { radiusMm: 10, fit, holdout, toleranceMmS: 0.01 })
}

function close(actual: number | null, expected: number) {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-8, `expected ${expected}, got ${actual}`)
}

test('opposite slip directions identify the pair and predict sliding and sticking at new speeds', async (t) => {
  const result = await calibration(t)(fit, [fast, slow])
  close(result.restitution, 0.6)
  close(result.friction, 0.25)
  assert.equal(result.holdout.passed, true)
  close(result.holdout.maxErrorMmS, 0)
})

test('sticking only bounds friction, even with a perfect sticking holdout or a sliding holdout', async (t) => {
  const calibrate = calibration(t)
  for (const held of [slow, fast]) {
    const result = await calibrate([reverseStick, stick], [held])
    close(result.restitution, 0.6)
    assert.equal(result.friction, null)
    // The strongest constraint is max(32/160, 20/160).
    close(result.frictionLowerBound, 0.2)
    assert.equal(result.holdout.passed, false)
  }
})

test('a conflicting rebound contributes the maximum error without changing the fit', async (t) => {
  const conflict = impact('conflict', fast.before, [180, 125, 30])
  const result = await calibration(t)(fit, [conflict, slow])
  close(result.restitution, 0.6)
  close(result.friction, 0.25)
  assert.equal(result.holdout.passed, false)
  close(result.holdout.maxErrorMmS, 5)
})

test('holdout tolerance applies to spin error converted to mm/s at the surface', async (t) => {
  const calibrate = calibration(t)
  for (const delta of [0.0005, 0.002]) {
    const measured = impact('spin', fast.before, [180, 120, 30 + delta])
    const { holdout } = await calibrate(fit, [measured])
    close(holdout.maxErrorMmS, 10 * delta)
    assert.equal(holdout.passed, 10 * delta < 0.01)
  }
})

test('rejects non-approaching inputs and downward rebounds', async (t) => {
  const calibrate = calibration(t)
  await calibrate(fit, [fast, slow])
  for (const vz of [0, 100]) {
    await assert.rejects(calibrate([...fit, impact('invalid', [150, vz, -5], forward.after)], [slow]))
  }
  await assert.rejects(calibrate(fit, [impact('downward', fast.before, [180, -120, 30])]))
})

test('impact ids must be unique within each split and across splits', async (t) => {
  const calibrate = calibration(t)
  await calibrate(fit, [fast, slow])
  await assert.rejects(calibrate([...fit, { ...fast, id: forward.id }], [slow]))
  await assert.rejects(calibrate(fit, [fast, { ...slow, id: fast.id }]))
  await assert.rejects(calibrate(fit, [{ ...fast, id: stick.id }]))
})

test('noise cannot identify friction when sticking fits the tolerance', async (t) => {
  const noisy = impact('noise', stick.before, [80.001, 60, 7.9999])
  const result = await calibration(t)([noisy], [slow])
  assert.equal(result.status, 'underdetermined')
  assert.equal(result.friction, null)
  assert.equal(result.fitFrictionRange?.max, null)
  const vertical = impact('vertical', [0, -10, 0], [0, 6, 0])
  const none = await calibration(t)([vertical], [slow])
  assert.equal(none.friction, null)
  assert.equal(none.frictionLowerBound, null)
  await assert.rejects(calibration(t)([vertical], [{ ...vertical, id: 'renamed' }]), /repeats/)
})

test('validated edit is pinned and reproduces the held-out impact in a native scene', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = sceneSchema.parse(graze)
  const [vx, vz, wy] = fast.before
  Object.assign(scene.parts!.left, {
    dimensions: [20, 20, 20],
    position: [0, 0, 10 - vz * scene.physics!.dt],
  })
  Object.assign(scene.parts!.right, { shape: 'box', dimensions: [100, 100, 2], position: [0, 0, -1] })
  Object.assign(scene.physics!.bodies.left, {
    velocity: [vx, 0, vz],
    angularVelocity: [0, wy, 0],
    mass: 2.7,
  })
  Object.assign(scene.physics!.bodies.right, {
    shape: 'box',
    restitutionCurve: [
      { speedMmS: 0, restitution: 1 },
      { speedMmS: 500, restitution: 0.9 },
    ],
  })
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Calibration trial',
    scene,
  })
  const options = {
    radiusMm: 10,
    fit,
    holdout: [fast],
    toleranceMmS: 0.01,
    target: { revision, sphere: 'left', support: 'right' },
  }
  const { edit, fitFrictionRange } = await studio.call('calibrate_impact', options)
  assert.ok(edit)
  close(fitFrictionRange!.min, 0.249975)
  close(fitFrictionRange!.max, 0.250025)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  const failed = await studio.call('calibrate_impact', {
    ...options,
    holdout: [impact('wrong', fast.before, [180, 125, 30])],
  })
  assert.equal(failed.edit, null)
  assert.equal(failed.status, 'outsideTolerance')
  assert.equal((await studio.call('calibrate_impact', { ...options, fit: [stick] })).edit, null)
  const heldStick = await studio.call('calibrate_impact', { ...options, holdout: [slow] })
  assert.equal(heldStick.holdout.passed, true)
  assert.equal(heldStick.status, 'unconfirmedFriction')
  assert.equal(heldStick.edit, null)
  assert.equal(edit.changes.physics.bodies.right.restitutionCurve, undefined)
  const applied = await studio.call('edit', edit)
  const old = await studio.call('inspect', { revision })
  assert.deepEqual(old.scene.physics, scene.physics)
  await assert.rejects(studio.call('edit', edit))
  const { frames } = await studio.call('simulate', {
    steps: 1,
    observe: ['left'],
    revision: applied.revision,
  })
  const { velocityMmS, spinRadS } = frames[1].motion!.left
  close(velocityMmS[0], fast.after[0])
  close(velocityMmS[2], fast.after[1])
  close(spinRadS[1], fast.after[2])
})

test('bounded synthetic noise across 100 radius, friction and restitution combinations', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  for (const e of [0, 0.1, 0.4, 0.8, 1]) {
    for (const mu of [0, 0.02, 0.25, 0.7, 1.2]) {
      for (const r of [0.5, 2, 14, 100]) {
        // Perturb each measured outgoing component by at most 0.002 mm/s
        // at the surface. Alternate slip direction independently of spin.
        const trial = (i: number) => {
          const speed = 80 + 5 * i,
            w = (i - 3) * 0.8
          const slip = (i % 2 ? -1 : 1) * speed * (i + 0.5) * 2
          const vx = r * w + slip
          const d = Math.min((1 + e) * speed * mu, Math.abs(slip) / 3.5) * Math.sign(slip)
          return impact(
            'measurement' + i,
            [vx, -speed, w],
            [
              vx - d + 0.002 * Math.cos(i),
              Math.max(0, e * speed + 0.002 * Math.sin(i)),
              w + (2.5 * d + 0.002 * Math.cos(2 * i)) / r,
            ],
          )
        }
        const result = await studio.call('calibrate_impact', {
          radiusMm: r,
          fit: [1, 2, 3, 4, 5, 6].map(trial),
          holdout: [7, 8, 9].map(trial),
          toleranceMmS: 0.01,
        })
        const label = JSON.stringify({ r, e, mu })
        assert.equal(result.status, 'validated', label)
        assert.ok(Math.abs(result.restitution - e) < 1e-5, label)
        assert.ok(result.friction !== null && Math.abs(result.friction - mu) < 1e-5, label)
        assert.ok(result.holdout.maxErrorMmS < 0.003, label)
      }
    }
  }
})
