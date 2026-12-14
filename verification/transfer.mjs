// Independent reference for 1D elastic impacts. Remove the diameters,
// let the free paths pass through one another, then sort by position.
import assert from 'node:assert/strict'
import template from '../examples/oblique-transfer.json' with { type: 'json' }
import { evaluate } from '../src/scene.ts'
import { simulate } from '../src/physics.ts'

let seed = 8231
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const count = 6,
  scenes = 128
const { dt } = template.physics
const observe = Array.from({ length: count }, (_, i) => 'b' + i)
let crossings = 0,
  pairs = 0,
  maxPositionError = 0,
  maxVelocityError = 0,
  maxImpulseError = 0,
  maxTimeError = 0
const covered = new Set()
for (let run = 0; run < scenes; run++) {
  const parts = {},
    bodies = {}
  let x = 0
  const paths = observe.map((name, i) => {
    const shape = ['box', 'sphere', 'cylinder'][Math.floor(3 * random())]
    const v = (random() - 0.5) * 72
    x += 0.025 + random() * 0.08
    parts[name] = { ...template.parts.left, shape, position: [2 * i + x, 0, 0] }
    bodies[name] = { ...template.physics.bodies.left, shape, velocity: [v, 0, 0] }
    return { x, v, end: x + v * dt }
  })
  const expected = []
  for (const [i, a] of paths.entries())
    for (const b of paths.slice(i + 1)) {
      if (a.end <= b.end) continue
      const t = (b.x - a.x) / (a.v - b.v)
      const rank = paths.filter((c) => c !== a && c !== b && c.x + c.v * t < a.x + a.v * t).length
      expected.push({ rank, t, impulse: a.v - b.v })
      crossings++
    }
  const scene = evaluate({ ...template, parts, physics: { ...template.physics, bodies } })
  expected.sort((a, b) => a.t - b.t)
  const { frames, profile, impactLog } = await simulate(scene, 1, 1, {
    observe,
    profile: true,
    impactLog: { minClosingMmS: 1e-8 },
  })
  const { sphereSplits, boxSplits, cylinderSplits } = profile.diagnostics
  assert.equal(
    sphereSplits + boxSplits + cylinderSplits,
    expected.length,
    'crossing count in scene ' + run,
  )
  const frame = frames[1]
  const keys = [...new Set(expected.map((e) => e.rank))].sort()
  assert.deepEqual(
    frame.contacts,
    keys.map((i) => observe.slice(i, i + 2)),
    'contacts in scene ' + run,
  )
  pairs += keys.length
  assert.equal(impactLog.total, expected.length, 'logged count in scene ' + run)
  for (const [index, { rank: i, t, impulse }] of expected.entries()) {
    const pair = observe.slice(i, i + 2)
    covered.add(
      pair
        .map((k) => parts[k].shape)
        .sort()
        .join('/'),
    )
    const event = impactLog.events[index]
    assert.deepEqual(event.pair, pair, 'order in scene ' + run)
    maxTimeError = Math.max(maxTimeError, Math.abs(event.seconds - t))
    maxImpulseError = Math.max(maxImpulseError, Math.abs(event.normalImpulseKgMmS - impulse))
  }
  paths.sort((a, b) => a.end - b.end)
  for (const [i, p] of paths.entries()) {
    const m = frame.motion[observe[i]]
    assert.ok(Math.hypot(...m.spinRadS) < 1e-6, 'spurious spin on ' + observe[i] + ' in scene ' + run)
    maxPositionError = Math.max(
      maxPositionError,
      Math.hypot(m.centerMm[0] - 2 * i - p.end, m.centerMm[1], m.centerMm[2]),
    )
    maxVelocityError = Math.max(
      maxVelocityError,
      Math.hypot(m.velocityMmS[0] - p.v, m.velocityMmS[1], m.velocityMmS[2]),
    )
  }
  assert.ok(
    maxImpulseError < 1e-6 && maxTimeError < 1e-7 && maxPositionError < 1e-6 && maxVelocityError < 1e-5,
    JSON.stringify({ run, maxPositionError, maxVelocityError, maxImpulseError, maxTimeError }),
  )
}
assert.equal(covered.size, 6)
console.log(
  JSON.stringify({
    scenes,
    crossings,
    pairs,
    maxPositionError,
    maxVelocityError,
    maxImpulseError,
    maxTimeError,
  }),
)
