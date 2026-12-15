import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, sceneSchema, tuneBallistic } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import base from '../examples/rebound.json' with { type: 'json' }
import drum from '../examples/rolling.json' with { type: 'json' }
import input from '../examples/requests/check-drum.json' with { type: 'json' }
import { ballisticSchema } from '../src/physics/ballistic.js'

const { marble, tray } = base.physics.bodies
function slide(speed: number, shape: 'sphere' | 'cylinder' = 'sphere') {
  return evaluate({
    ...base,
    parts: {
      ...base.parts,
      marble: {
        ...base.parts.marble,
        shape,
        rotation: shape === 'cylinder' ? [-90, 0, 0] : [0, 0, 0],
        position: [-40, 0, 6],
      },
    },
    physics: {
      ...base.physics,
      dt: 1 / 100,
      gravity: [0, 0, -100],
      bodies: {
        marble: { ...marble, shape, velocity: [speed, 0, 0], friction: 0.2, restitution: 0 },
        tray: { ...tray, friction: 0.2, restitution: 0 },
      },
    },
  })
}
const rolling = {
  normal: [0, 0, 1] as [number, number, number],
  radiusMm: 6,
  friction: 0.2,
  toleranceMmS: 1e-6,
  toleranceRadS: 1e-6,
}
const ballistic = { body: 'marble', toleranceMm: 1e-6, rolling }
test('sustained sphere slide, including transition halfway through a tick', async () => {
  for (const speed of [35, 35.35, -14.35]) {
    const result = await simulate(slide(speed), 100, 100, { ballistic, observe: ['marble'] })
    const b = result.ballistic!
    assert.ok(b.passed, JSON.stringify(b.firstMismatch))
    const transition = Math.abs(speed) / 70
    assert.ok(Math.abs(b.rolling!.initialSlipEndSeconds! - transition) < 1e-12)
    const angle = ((Math.sign(speed) * 50) / 6) * transition * (1 - transition / 2)
    const q = result.frames[1].motion!.marble.orientation
    assert.ok(Math.abs(Math.abs(q[1]) - Math.abs(Math.sin(angle / 2))) < 1e-8)
  }
})
test('sideways cylinder balances both supports and transitions on or between ticks', async () => {
  for (const speed of [30, 30.3, -12.3]) {
    const result = await simulate(slide(speed, 'cylinder'), 100, 100, { ballistic, observe: ['marble'] })
    assert.ok(result.ballistic!.passed, JSON.stringify(result.ballistic!.firstMismatch))
    const t = Math.abs(speed) / 60
    const angle = ((Math.sign(speed) * 40) / 6) * t * (1 - t / 2)
    const [x, y, z, w] = result.frames[1].motion!.marble.orientation
    // Undo the initial quarter turn around X before checking signed roll.
    assert.ok(Math.abs(2 * Math.atan2(y + z, w - x) - angle) < 1e-8)
  }
})
test('drum reference detects wrong spin independently of center and velocity', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Drum',
    scene: sceneSchema.parse(drum),
  })
  const watch = ballisticSchema.parse(input.ballistic)
  const good = await studio.call('simulate', { revision, ...input, ballistic: watch })
  assert.ok(good.ballistic!.passed)
  const wrong = { ...watch, rolling: { ...watch.rolling!, radiusMm: 11 } }
  const result = await tuneBallistic(evaluate(drum).scene, {
    steps: 100,
    watches: [wrong],
    alternatives: [{ substeps: 2 }],
  })
  assert.equal(result.selected, null)
  const check = result.trials[0].checks[0]
  assert.ok(check.peak.errorMm < 1e-6)
  assert.ok(check.rolling!.peakVelocity.velocity!.errorMmS < 1e-6)
  assert.ok(check.rolling!.peakSpin.spin!.errorRadS > 0.1)
  assert.equal(check.firstMismatch!.tick, 1)
})
test('reject invalid rolling setups', async () => {
  const frame = slide(35)
  await assert.rejects(
    simulate(frame, 2, 1, {
      ballistic: { ...ballistic, plane: { normal: [0, 0, 1], centerOffsetMm: 6, restitution: 1 } },
    }),
    /either rolling/,
  )
  await assert.rejects(
    simulate(frame, 2, 1, { ballistic: { ...ballistic, rolling: { ...rolling, normal: [0, 1, 1] } } }),
    /Invalid rolling/,
  )
})

test('tuner preserves endpoint replays and proposes precise sliding timing', async () => {
  const scene = slide(35).scene
  delete scene.physics!.contactTiming
  const result = await tuneBallistic(scene, {
    steps: 100,
    watches: [ballistic],
    alternatives: [{ contactTiming: 'entry' }],
  })
  assert.equal(result.selected, 1)
  assert.ok(Math.abs(result.trials[0].checks[0].peak.errorMm - 0.05) < 1e-9)
  assert.ok(result.trials[1].checks[0].peak.errorMm < 1e-6)
  assert.equal(scene.physics!.contactTiming, undefined)
})
