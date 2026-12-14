import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'
import source from '../examples/glancing.json' with { type: 'json' }
import transfer from '../examples/oblique-transfer.json' with { type: 'json' }
import { openStudio, sceneSchema } from '../src/sdk.js'

// Equal masses with elastic, centered impacts transfer the entire
// incoming velocity. The gaps are distances travelled by the pulse.
const gaps = [0.04, 0.06, 0.08]
const speed = 36
function relay(shapes: string[], entry = true) {
  const parts: Record<string, unknown> = {},
    bodies: Record<string, unknown> = {}
  let x = 0
  shapes.forEach((shape, i) => {
    if (i) x += 2 + gaps[i - 1]
    parts['p' + i] = { ...source.parts.left, shape, position: [x, 0, 0] }
    bodies['p' + i] = { ...source.physics.bodies.left, shape, velocity: [i ? 0 : speed, 0, 0] }
  })
  return {
    ...source,
    parts,
    physics: { ...source.physics, bodies, ...(entry ? { contactTiming: 'entry' } : {}) },
  }
}

for (const shapes of [
  ['sphere', 'sphere', 'box', 'cylinder'],
  ['sphere', 'cylinder', 'cylinder', 'box'],
  ['box', 'box', 'sphere', 'cylinder'],
])
  test('one tick transfers momentum through ' + shapes.join(' → '), async () => {
    const scene = evaluate(relay(shapes))
    const observe = Object.keys(scene.scene.parts!)
    const result = await simulate(scene, 1, 1, { observe, profile: true })
    const end = result.frames[1]
    const pairs = gaps.map((_, i) => ['p' + i, 'p' + (i + 1)] as [string, string])
    assert.deepEqual(end.contacts, pairs)
    let elapsed = 0
    for (const [i, pair] of pairs.entries()) {
      elapsed += gaps[i] / speed
      const probe = await simulate(scene, 1, 1, {
        observe,
        impact: true,
        stop: { kind: 'contact', phase: 'begin', pair },
      })
      assert.ok(Math.abs(probe.impact!.seconds - elapsed) < 1e-8)
      assert.deepEqual(probe.frames, result.frames)
    }
    let x = 0
    for (const [i, name] of observe.entries()) {
      if (i) x += 2 + gaps[i - 1]
      const m = end.motion![name]
      const expected = i === 3 ? speed * (source.physics.dt - elapsed) : gaps[i]
      assert.ok(Math.abs(m.centerMm[0] - x - expected) < 1e-6, JSON.stringify(m))
      assert.ok(Math.abs(m.velocityMmS[0] - (i === 3 ? speed : 0)) < 1e-5, JSON.stringify(m))
    }
  })

test('glancing hit redirects the pulse into a rotated box in the same tick', async () => {
  const scene = evaluate(transfer)
  const observe = ['left', 'right', 'target']
  const result = await simulate(scene, 1, 1, {
    observe,
    impact: true,
    stop: { kind: 'contact', phase: 'begin', pair: ['right', 'target'] },
  })
  assert.deepEqual(result.frames[1].contacts, [
    ['left', 'right'],
    ['right', 'target'],
  ])
  assert.ok(Math.abs(result.impact!.seconds - 0.005) < 1e-8)
  // First normal is (3/5,4/5,0). The incoming sphere keeps its tangent.
  // Its normal component, 21.6 mm/s, passes through the second sphere.
  const motion = result.frames[1].motion!
  for (const [name, expected] of Object.entries({
    left: [23.04, -17.28, 0],
    right: [0, 0, 0],
    target: [12.96, 17.28, 0],
  })) {
    const m = motion[name]
    for (const [i, v] of expected.entries())
      assert.ok(Math.abs(m.velocityMmS[i] - v) < 1e-6, JSON.stringify(m))
  }
})

test('contact timing survives a studio revision and its sphere entry verifies', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Oblique transfer',
    scene: sceneSchema.parse(transfer),
  })
  const result = await studio.call('simulate', {
    revision,
    steps: 1,
    profile: true,
    impactLog: {},
    certificate: { tick: 1, pair: ['left', 'right'], sweeps: true, check: !!process.env.TEST_LEAN },
  })
  assert.equal(result.impactLog!.total, 2)
  assert.equal(result.certificate!.sweepChecks, 1)
  assert.equal(
    result.certificate!.status,
    process.env.TEST_LEAN ? 'verified' : 'unchecked',
    JSON.stringify(result.certificate),
  )
  assert.equal(result.profile!.diagnostics!.sphereSplits, 2)
})

test('entry timing requires the native backend', () => {
  assert.throws(
    () => evaluate({ ...transfer, physics: { ...transfer.physics, backend: 'rapier' } }),
    /contactTiming requires native/,
  )
})

test('existing timing and disabled CCD leave endpoint overlaps on the ordinary solver', async () => {
  for (const entry of [true, false]) {
    const input = relay(['sphere', 'sphere'], entry)
    if (entry)
      for (const body of Object.values(input.physics.bodies))
        Object.assign(body as object, { ccd: false })
    const result = await simulate(evaluate(input), 1, 1, { profile: true })
    assert.equal(result.profile!.diagnostics!.sphereSplits, 0)
    assert.deepEqual(result.frames[1].contacts, [['p0', 'p1']])
  }
})

test('a rotating cylinder entering a post resolves before the final overlapping pose', async () => {
  const angle = (44.5 * Math.PI) / 180
  const input = {
    ...source,
    parts: {
      left: { ...source.parts.left, shape: 'cylinder', position: [0, 0, 0], rotation: [0, 44, 0] },
      right: {
        ...source.parts.right,
        shape: 'cylinder',
        position: [1 + Math.cos(angle) + Math.sin(angle), 0, 0],
      },
    },
    physics: {
      ...source.physics,
      contactTiming: 'entry',
      bodies: {
        left: {
          ...source.physics.bodies.left,
          shape: 'cylinder',
          velocity: [0, 0, 0],
          angularVelocity: [0, Math.PI / 180 / source.physics.dt, 0],
        },
        right: { ...source.physics.bodies.right, shape: 'cylinder' },
      },
    },
  }
  const result = await simulate(evaluate(input), 1, 1, {
    profile: true,
    impact: true,
    stop: { kind: 'contact', phase: 'begin', pair: ['left', 'right'] },
  })
  assert.equal(result.profile!.diagnostics!.cylinderSplits, 1)
  assert.ok(Math.abs(result.impact!.fraction - 0.5) < 0.0002)
})
