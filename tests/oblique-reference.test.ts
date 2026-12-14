import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import scene from '../examples/glancing.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

async function checkImpact(
  ma: number,
  mb: number,
  restitution: number,
  regime: 'frictionless' | 'sliding' | 'sticking',
) {
  const friction = { frictionless: 0, sliding: 0.05, sticking: 0.8 }[regime]
  const label = JSON.stringify({ ma, mb, restitution, regime })
  const n = new Vector3(2 / 7, -3 / 7, 6 / 7)
  const a = new Vector3(18, -6, 9)
  const b = new Vector3(-12, 3, 2)
  const ra = 1
  const rb = friction ? 2 : 1
  const wa = friction ? new Vector3(3, -4, 2) : new Vector3()
  const wb = friction ? new Vector3(-2, 1, 5) : new Vector3()

  // Back up one free-flight step from first touch at centers 0 and (ra + rb)n.
  const { parts, physics } = structuredClone(scene)
  parts.left.dimensions = [2 * ra, 2 * ra, 2 * ra]
  parts.right.dimensions = [2 * rb, 2 * rb, 2 * rb]
  parts.left.position = a.clone().multiplyScalar(-physics.dt).toArray()
  parts.right.position = n
    .clone()
    .multiplyScalar(ra + rb)
    .addScaledVector(b, -physics.dt)
    .toArray()
  const body = { ...physics.bodies.left, restitution, friction }
  const left = { ...body, mass: ma, velocity: a.toArray(), angularVelocity: wa.toArray() }
  const right = { ...body, mass: mb, velocity: b.toArray(), angularVelocity: wb.toArray() }
  physics.bodies = { left, right }
  const frame = evaluate({ ...scene, parts, physics })
  const { frames } = await simulate(frame, 1, 1, { observe: ['left', 'right'] })
  assert.deepEqual(frames[1].contacts, [['left', 'right']], label)

  // Left minus right surface velocity at offsets +ra*n and -rb*n.
  const relative = a.clone().sub(b)
  const closing = relative.dot(n)
  const slip = relative
    .addScaledVector(n, -closing)
    .addScaledVector(wa.clone().cross(n), ra)
    .addScaledVector(wb.clone().cross(n), rb)

  // Restitution reverses the normal speed. Tangential impulse also changes
  // each surface speed by Jt*r²/I, with I = 2mr²/5 for a solid sphere.
  const inverseMass = 1 / ma + 1 / mb
  const normal = ((1 + restitution) * closing) / inverseMass
  const sticking = slip.length() / (3.5 * inverseMass)
  const limit = friction * normal
  if (regime === 'sliding') assert.ok(0 < limit && limit < sticking, label)
  if (regime === 'sticking') assert.ok(0 < sticking && sticking < limit, label)
  const impulse = n
    .clone()
    .multiplyScalar(normal)
    .addScaledVector(slip.normalize(), Math.min(limit, sticking))

  // Opposite impulses and opposite lever arms give both spins the same torque direction.
  const moment = n.clone().cross(impulse)
  for (const [id, v, w, mass, radius, sign] of [
    ['left', a, wa, ma, ra, -1],
    ['right', b, wb, mb, rb, 1],
  ] as const) {
    const { velocityMmS, spinRadS } = frames[1].motion![id]
    const velocity = v.clone().addScaledVector(impulse, sign / mass)
    const spin = w.clone().addScaledVector(moment, -5 / (2 * mass * radius))
    for (const [quantity, actual, expected] of [
      ['velocity', velocityMmS, velocity],
      ['spin', spinRadS, spin],
    ] as const) {
      for (const [i, x] of expected.toArray().entries()) {
        assert.ok(
          Math.abs(actual[i] - x) < 1e-9,
          `${label} ${id} ${quantity} axis ${i}: ${actual[i]} vs ${x}`,
        )
      }
    }
  }
}

test('native frictionless spheres match the oblique two-body solution', async () => {
  for (const [ma, mb] of [
    [1, 1],
    [1, 4],
    [3, 2],
  ]) {
    for (const restitution of [0, 0.4, 1]) {
      await checkImpact(ma, mb, restitution, 'frictionless')
    }
  }
})

for (const regime of ['sliding', 'sticking'] as const) {
  test(`native spinning spheres match the oblique two-body solution with ${regime} friction`, async () => {
    await checkImpact(3, 2, 0.4, regime)
  })
}
