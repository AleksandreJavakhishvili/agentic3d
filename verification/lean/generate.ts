import { velocityDriveChecks } from '../velocity-drive.js'
import { movingFiberChecks } from '../moving-fibers.js'
import { single } from '../strand-fixture.js'
import { openPhysics } from '../../src/sdk.js'
import { energyChecks } from '../energy.js'
import { carrierChecks } from '../carriers.js'
import { sweepPredicate } from '../../src/physics/sweep-certificate.js'
import { sphereEntry } from '../../src/physics/rigid-crossing.js'
import { Quaternion, Vector3 } from 'three'
import { literals } from '../../src/physics/lean-values.js'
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
  'BoxGap',
  'Sweep',
  'Motor',
  'VelocityDrive',
  'Strand',
  'Contact',
  'RigidReading',
  'Material',
  'MaterialBounds',
  'ImpactLaw',
  'Fiber',
  'FiberSolid',
  'Balance',
  'RotationReaction',
  'Carrier',
  'ConstrainedCarrier',
  'Inertia',
  'Mechanical',
  'Support',
  'SupportEvidence',
  'SupportMotion',
  'Joint',
  'Control',
  'ExponentialControl',
  'JointInertia',
  'ConstrainedJoint',
  'JointGeometry',
  'JointPose',
  'SliderPose',
  'HingePose',
  'JointClock',
  'JointSetup',
  'JointMotion',
  'JointDrift',
  'JointCorrection',
  'InertiaSymmetry',
  'CompoundImpact',
  'ContactGeometry',
]) {
  console.log(
    readFileSync(new URL(`./${source}.lean`, import.meta.url), 'utf8').replace(/^import Std\r?\n/, ''),
  )
}
// Prescribe world spin independently of the engine's quaternion logarithm.
// A constant rate error can cancel from angular acceleration on a principal axis.
function arcCase(angle: number, reported: number, flip = false) {
  const start = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.7)
  const axis = new Vector3(2, -3, 5).normalize()
  const end = new Quaternion().setFromAxisAngle(axis, angle).multiply(start)
  const dt = 0.003
  const rate = axis.multiplyScalar(reported / dt).toArray()
  const a = start.toArray()
  const b = end.toArray().map((x) => (flip ? -x : x))
  const { scale, literal, vector } = literals([...a, ...b, dt, ...rate])
  const pose = (q: number[]) => '⟨' + vector(q.slice(0, 3)) + ',' + literal(q[3]) + '⟩'
  return ['SupportMotion.arc', scale, literal(dt), pose(a), pose(b), vector(rate)].join(' ')
}
checkObservation('restArc', arcCase(0, 0), arcCase(0, 2 * Math.PI))
checkObservation('smallArc', arcCase(1e-8, 1e-8), arcCase(1e-8, 0))
checkObservation('worldArc', arcCase(-1.2, -1.2, true), arcCase(-1.2, 1.2, true))
checkObservation('nearHalfArc', arcCase(Math.PI - 2e-7, Math.PI - 2e-7), arcCase(Math.PI, Math.PI))

for (const [i, statement] of [...statements].entries()) {
  console.log(`theorem observed${i} : ${statement} = true := by decide +kernel`)
}
function checkObservation(name: string, actual: string, altered: string) {
  console.log(`theorem ${name} : ${actual} = true := by decide +kernel`)
  console.log(`example : ${altered} = false := by decide +kernel`)
}

let crossings = 0,
  misses = 0
for (const backend of ['native', 'rapier'] as const) {
  for (const shape of ['sphere', 'box', 'cylinder']) {
    const sphere = shape === 'sphere'
    const paths = [[-4, 0, 7.5, 720]]
    for (const height of [7, 7.5, 8, 8.5, 9])
      for (const speed of [960, 1200, 1680, 2400])
        for (const origin of [-3, -5])
          for (const offset of sphere ? [0, 0.25, 0.75, 1, 1.01, 1.125, 1.25] : [0])
            paths.push([origin, offset, height, speed])
    for (const [i, [x, y, z, v]] of paths.entries()) {
      const world = await openPhysics(single(backend, shape, [x, y, z], true, [v, 0, 0], true))
      try {
        const start = world.motion('shoe').centerMm
        world.step()
        const finish = world.motion('shoe').centerMm
        assert.deepEqual(start, [x, backend === 'rapier' ? Math.fround(y) : y, z])
        assert.deepEqual(finish.slice(1), start.slice(1))
        const contact = world.strandState().brush.solidContact!
        assert.equal(contact.sweepLimitHits, 0)
        const id = backend + '_' + shape
        const scale = BigInt(S)
        const delta = scale / 1000n
        const args = [start[0], finish[0], start[1], start[2]].map((n) => literal(n, S)).join(' ')
        const statement = (miss: boolean, lo: bigint, hi: bigint) =>
          `Sweep.straightBracket ${sphere} ${miss} ${scale} ${args} ${lo} ${hi}`
        if (!contact.firstSweep) {
          assert.equal(contact.corrections, 0)
          misses++
          checkObservation(
            'miss_' + id + '_' + i,
            statement(true, 0n, 0n),
            statement(false, 0n, scale / 16777216n),
          )
          continue
        }
        crossings++
        assert.equal(contact.firstSweep.link, 1)
        const time = BigInt(literal(contact.firstSweep.fraction, S))
        const lower = BigInt(literal(contact.firstSweep.lowerFraction, S))
        checkObservation(
          'bracket_' + id + '_' + i,
          statement(false, lower, time),
          statement(false, lower + delta, time + delta),
        )
        if (i === 0) {
          const entry = (t: bigint) => `Sweep.straightEntry ${sphere} ${t} ${scale}`
          checkObservation('entry_' + id, entry(time), entry(time + delta))
        }
      } finally {
        world.free()
      }
    }
  }
}
assert.deepEqual([crossings, misses], [566, 160])
for await (const statement of movingFiberChecks()) console.log(statement)
for (const i of [0, 40, 80]) console.log(`#print axioms MovingFiber${i}.fiber0`)
for await (const statement of carrierChecks()) console.log(statement)
console.log('#print axioms upper40')
for await (const statement of energyChecks()) console.log(statement)
for await (const statement of velocityDriveChecks()) console.log(statement)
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
#print axioms Inertia.symmetry
#print axioms Inertia.angularWork
#print axioms Inertia.compoundWork
#print axioms ContactGeometry.directionalSeparation
-- Symmetry and positive diagonals alone would accept this indefinite tensor.
example : Mechanical.validTensor ⟨⟨0,0,0⟩,⟨1,0,2⟩,⟨0,1,0⟩,⟨2,0,1⟩,[]⟩ = false := by decide +kernel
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
#print axioms BoxGap.contact
#print axioms BoxGap.interval
#print axioms Sweep.certified
#print axioms Sweep.separation
#print axioms Sweep.strandChord
#print axioms Sweep.strandClear
#print axioms Sweep.solidClear
#print axioms Sweep.solidPlane
#print axioms Sweep.solidCover
#print axioms Sweep.solidBlend
#print axioms FiberFriction.coupled
#print axioms FiberFriction.passive
#print axioms Drag_native_1.coulomb0
#print axioms Drag_rapier_2.passivity0
#print axioms Sweep.fiberSlab
#print axioms Sweep.fiberSupport
#print axioms Sweep.fiberPolarization
#print axioms Sweep.fiberQuadratic
#print axioms bracket_native_sphere_2
#print axioms bracket_rapier_box_1
#print axioms miss_rapier_sphere_7
#print axioms Motor.midpoint
#print axioms Joint.unique
#print axioms Joint.completeSquare
#print axioms Joint.nonnegative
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
#print axioms Material.evaluateBounded
#print axioms Material.pairBounded
#print axioms Material.pairSymmetric
#print axioms Material.reboundBounded
#print axioms Joint.scalarMinimum
#print axioms Joint.sliderProjection
#print axioms Joint.sliderEndpoint
#print axioms Joint.hingeRayNorm
#print axioms Joint.speedBlend
#print axioms Joint.speedThroughout
#print axioms RotationReaction.noWork
#print axioms Mechanical.parallelAxis
#print axioms Support.edgeBalance
#print axioms Support.sampledQuadratic
#print axioms Support.pressureBalance
#print axioms Support.spinBalance
#print axioms Support.minimumTraction
#print axioms Support.separated
#print axioms Mechanical.springEnvelope
#print axioms Mechanical.springLoss
#print axioms observed871
`)
