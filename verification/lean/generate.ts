import { single } from '../strand-fixture.js'
import { openPhysics } from '../../src/sdk.js'
import { energyChecks } from '../energy.js'
import { carrierChecks } from '../carriers.js'
import { sweepPredicate } from '../../src/physics/sweep-certificate.js'
import { sphereEntry } from '../../src/physics/sphere-crossing.js'
import { Vector3 } from 'three'
import { bentImpacts } from '../bent.js'
import { chainImpacts } from '../chains.js'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { frictionImpacts } from '../friction.js'
import { centralImpacts } from '../central.js'

// Multiplying by a power of two is exact for these finite values.
// Fail closed if a future fixture needs a finer denominator.
function literal(value: number, scale: number) {
  const n = BigInt(value * scale)
  assert.ok(Number(n) / scale === value)
  return n < 0n ? `(${n})` : String(n)
}

const statements = new Set<string>()
const S = 2 ** 64
for (const { ma, mb, va, vb, e, x, y } of centralImpacts()) {
  const args = [
    literal(ma, 8),
    literal(mb, 8),
    literal(va, S),
    literal(vb, S),
    literal(e, 4),
    literal(x, S),
    literal(y, S),
  ]
  statements.add(`Impact.accepts ${args.join(' ')}`)
}
assert.equal(statements.size, 768)
for (const { mu, vy, vz, iy, iz, velocity, spin, impulse } of frictionImpacts()) {
  const args = [
    literal(1, S),
    literal(mu, 4),
    literal(vy, S),
    literal(vz, S),
    literal(iy, 1),
    literal(iz, 1),
    ...[...velocity, ...spin, ...impulse].map((value) => literal(value, S)),
  ]
  statements.add(`Friction.accepts ${args.join(' ')}`)
}
assert.equal(statements.size, 843)
for await (const { spin, keys, run, end } of chainImpacts()) {
  assert.equal(run.breakpoint, null)
  const a = end.ball0,
    b = end.ball1
  const args = [
    1,
    spin,
    a.velocityMmS[0],
    a.velocityMmS[1],
    a.spinRadS[2],
    b.velocityMmS[1],
    b.spinRadS[2],
  ].map((x) => literal(x, S))
  const followers = keys.slice(1).map((k) => literal(end[k].velocityMmS[0], S))
  statements.add(`Chain.accepts ${args.join(' ')} [${followers.join(',')}]`)
}
assert.equal(statements.size, 852)
for await (const { p, q, m, run, end } of bentImpacts()) {
  assert.equal(run.breakpoint, null)
  const motion = [end.left, end.middle, end.right].flatMap((body) => {
    assert.deepEqual(
      [body.velocityMmS[2], ...body.spinRadS.slice(0, 2)].map((value) => Math.abs(value)),
      [0, 0, 0],
    )
    return [body.velocityMmS[0], body.velocityMmS[1], body.spinRadS[2]].map((x) => literal(x, S))
  })
  statements.add(`Bent.accepts ${[literal(1, S), p, q, m, ...motion].join(' ')}`)
}
assert.equal(statements.size, 867)
for (const [p, v, r, a = new Vector3()] of [
  [new Vector3(-0.15, 1.999, 0), new Vector3(0.3, 0, 0), 2],
  [new Vector3(2, 0, 0), new Vector3(-4, 0, 0), 1],
  [new Vector3(1, 2, -2), new Vector3(-2, -4, 5), 1],
  [new Vector3(-3, 1, 0), new Vector3(5, -1, 0), 1],
  [new Vector3(0, 2.005, 0), new Vector3(0, -0.04, 0), 2, new Vector3(0, 0.04, 0)],
] as const) {
  const t = sphereEntry(p, v, a, r)
  assert.ok(t !== undefined)
  statements.add(
    sweepPredicate({ p: p.toArray(), v: v.toArray(), a: a.toArray(), radius: r, fraction: t }),
  )
}
assert.equal(statements.size, 872)
console.log('import Std')
for (const source of [
  'Impact',
  'Friction',
  'Chain',
  'Bent',
  'Band',
  'Sweep',
  'Strand',
  'Contact',
  'Balance',
  'Carrier',
  'Mechanical',
]) {
  console.log(
    readFileSync(new URL(`./${source}.lean`, import.meta.url), 'utf8').replace(/^import Std\r?\n/, ''),
  )
}
for (const [i, statement] of [...statements].entries()) {
  console.log(`theorem observed${i} : ${statement} = true := by decide +kernel`)
}
for (const backend of ['native', 'rapier'] as const) {
  for (const shape of ['sphere', 'box', 'cylinder']) {
    const world = await openPhysics(single(backend, shape, [-4, 0, 7.5], true, [720, 0, 0], true))
    try {
      world.step()
      const contact = world.strandState().brush.solidContact!
      assert.equal(contact.sweepLimitHits, 0)
      assert.equal(contact.firstSweep?.link, 1)
      const time = literal(contact.firstSweep!.fraction, S)
      const predicate = 'Sweep.straightEntry ' + (shape === 'sphere') + ' '
      console.log(
        'theorem entry_' +
          backend +
          '_' +
          shape +
          ' : ' +
          predicate +
          time +
          ' ' +
          BigInt(S) +
          ' = true := by decide +kernel',
      )
      console.log(
        'example : ' +
          predicate +
          (BigInt(time) + BigInt(S) / 1000n) +
          ' ' +
          BigInt(S) +
          ' = false := by decide +kernel',
      )
    } finally {
      world.free()
    }
  }
}
for await (const statement of carrierChecks()) console.log(statement)
console.log('#print axioms upper40')
for await (const statement of energyChecks()) console.log(statement)
// Separating at the right speed while drifting together violates momentum.
// Stopping an elastic pair preserves momentum but violates restitution.
console.log(`
example : Impact.accepts 8 8 (-Impact.scale) Impact.scale 4 (2*Impact.scale) 0 = false := by decide +kernel
example : Impact.accepts 8 8 (-Impact.scale) Impact.scale 4 0 0 = false := by decide +kernel
-- Common drift of about 1e-11 mm/s at 1e6 mm/s passes the speed and
-- momentum tolerances but injects excess kinetic energy.
example : Impact.accepts 8 8 (1000000*Impact.scale) (1000000*Impact.scale) 0
    (1000000*Impact.scale + 184467441) (1000000*Impact.scale + 184467441) = false := by decide +kernel
#print axioms Impact.velocityBalance
#print axioms Impact.centralImpact
#print axioms Impact.energyBalance
#print axioms observed767
-- Dropping the entire tangential impulse leaves excessive slip.
example : Friction.accepts Impact.scale 8 (4*Impact.scale) (3*Impact.scale) 4 2
    0 (4*Impact.scale) (3*Impact.scale) 0 0 0 (2*Impact.scale) 0 0 = false := by decide +kernel
#print axioms Friction.minimumWork
#print axioms Friction.passiveFriction
#print axioms observed842
-- Correct leader speed, one incorrect follower in a three-sphere strike.
example : Chain.accepts Impact.scale 0 (-40*Impact.scale) 0 0 0 0
    [80*Impact.scale,79*Impact.scale] = false := by decide +kernel
#print axioms Chain.independent
#print axioms Chain.elastic
#print axioms observed851
-- Full friction in the same direction as slip violates the work law.
example : Bent.contact Impact.scale 10 (2*Impact.scale) Impact.scale Impact.scale = false := by decide +kernel
#print axioms Bent.slidingWork
#print axioms observed866
#print axioms Band.pivot
#print axioms Band.fill
#print axioms Band.offset
#print axioms Sweep.certified
#print axioms Sweep.separation
#print axioms Sweep.strandChord
#print axioms Sweep.strandClear
#print axioms Sweep.solidClear
#print axioms Sweep.solidPlane
#print axioms Sweep.solidCover
#print axioms Strand.nodeWork
#print axioms Strand.projection
#print axioms Strand.freeMomentum
#print axioms Strand.sharedAxis
#print axioms Strand.sumWork
#print axioms Strand.coupled
#print axioms Attachment.inertia
#print axioms Attachment.balance
#print axioms Attachment.freeFall
#print axioms Energy.projection
#print axioms Energy.passive
#print axioms Energy.compose
#print axioms Mechanical.springEnvelope
#print axioms Mechanical.springLoss
#print axioms observed871
`)
