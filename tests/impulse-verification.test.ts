import { impactAudit } from '../src/physics/impact-audit.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Quaternion, Vector3 } from 'three'
import { constraint, impulseRow } from '../src/physics/impulse.js'

function sphere(m: number, v: number) {
  return {
    invMass: 1 / m,
    invInertia: new Vector3().setScalar(2.5 / m),
    radius: 1,
    position: new Vector3(),
    velocity: new Vector3(v, 0, 0),
    spin: new Vector3(),
    inverse: new Quaternion(),
    orientation: new Quaternion(),
  }
}
// Exercise the exact-real obligations in verification/contact.py against
// the native floating-point impulse code, including its resting threshold.
test('central impacts conserve momentum, match restitution and never add energy', () => {
  const masses = [0.125, 1, 7, 100]
  for (const ma of masses)
    for (const mb of masses)
      for (const va of [-32, -1, 0, 3])
        for (const vb of [-1, 1, 8])
          for (const e of [0, 0.25, 0.75, 1]) {
            const a = sphere(ma, va),
              b = sphere(mb, vb)
            const resolve = constraint(a, b, new Vector3(), new Vector3(1, 0, 0), 0, e, 1)
            resolve()
            const x = a.velocity.x,
              y = b.velocity.x
            const speed = va - vb
            const expected = speed >= 0 ? speed : speed < -1 ? -e * speed : 0
            assert.ok(Math.abs(x - y - expected) < 1e-11)
            assert.ok(Math.abs(ma * x + mb * y - (ma * va + mb * vb)) < 1e-10)
            assert.ok(ma * x * x + mb * y * y <= ma * va * va + mb * vb * vb + 1e-9)
            assert.ok(resolve() < 1e-10)
          }
})

test('runtime audit catches silent momentum, energy and normal speed faults', () => {
  const contact = { n: new Vector3(1, 0, 0), overlap: 0, points: [new Vector3()] }
  for (const [left, right, metric] of [
    [2, -1, 'momentum'],
    [2, -2, 'energyGain'],
    [0, 0, 'normalSpeed'],
  ] as const) {
    const audit = impactAudit()
    const a = { ...sphere(1, -1), instance: { name: 'a' } },
      b = { ...sphere(1, 1), instance: { name: 'b' } }
    audit.begin(7, 2, 5)
    audit.record(a, b, contact, 0, 1, 0).push(() => new Vector3(left + 1, 0, 0))
    a.velocity.x = left
    b.velocity.x = right
    audit.finish()
    const report = audit.snapshot()
    assert.ok(report.violations > 0)
    assert.ok(report.failures[metric])
    assert.deepEqual(report.firstViolation!.pair, ['a', 'b'])
    assert.deepEqual(
      [report.firstViolation!.tick, report.firstViolation!.substep, report.firstViolation!.subdivision],
      [7, 2, 5],
    )
    report.firstViolation!.pair[0] = 'modified'
    assert.equal(audit.snapshot().firstViolation!.pair[0], 'a')
  }
})

test('audit catches spurious spin even with correct separation and no energy gain', () => {
  const audit = impactAudit()
  const a = { ...sphere(1, -1), instance: { name: 'a' } },
    b = { ...sphere(1, 1), instance: { name: 'b' } }
  audit.begin(1, 1, 1)
  audit
    .record(a, b, { n: new Vector3(1, 0, 0), overlap: 0, points: [new Vector3()] }, 0, 0, 0)
    .push(() => new Vector3(1, 0, 0))
  a.velocity.x = b.velocity.x = 0
  a.spin.z = 0.4
  audit.finish()
  assert.equal(audit.snapshot().firstViolation?.metric, 'angularImpulse')
  assert.equal(audit.snapshot().violations, 1)
})

test('point impulse checks detect invalid friction and torque even when total impulse is correct', () => {
  const contact = {
    n: new Vector3(1, 0, 0),
    overlap: 0,
    points: [new Vector3(0, 1, 0), new Vector3(0, -1, 0)],
  }
  for (const [load, tangent, metric] of [
    [0.5, 0, null],
    [0.6, 0, 'angularImpulse'],
    [0.5, 0.4, 'frictionCone'],
    [1.1, 0, 'normalImpulse'],
  ] as const) {
    const audit = impactAudit()
    const a = { ...sphere(1, -1), radius: 0, instance: { name: 'a' } },
      b = { ...sphere(1, 1), radius: 0, instance: { name: 'b' } }
    audit.begin(1, 1, 1)
    audit.record(a, b, contact, 0.5, 0, 0).push(
      () => new Vector3(load, tangent, 0),
      () => new Vector3(1 - load, -tangent, 0),
    )
    a.velocity.x = b.velocity.x = 0
    audit.finish()
    const report = audit.snapshot()
    assert.equal(report.points, 2)
    assert.equal(report.multiPoint, 1)
    assert.equal(report.failures.linearImpulse, undefined)
    if (metric) assert.ok(report.failures[metric])
    else assert.equal(report.violations, 0)
  }
})

test('paired friction updates match scalar rows through loading, sliding and release', () => {
  for (const dynamic of [true, false]) {
    const a = sphere(3, 0),
      b = sphere(7, 0)
    if (!dynamic) {
      b.invMass = 0
      b.invInertia.setScalar(0)
    }
    a.spin.set(0.2, 0.4, -0.6)
    b.spin.set(-0.3, 0.7, 0.1)
    const n = new Vector3(2, -1, 3).normalize()
    const t = new Vector3(1, 0, 0).cross(n).normalize()
    const u = n.clone().cross(t)
    const ra = new Vector3(0.5, 0.2, -0.1),
      rb = new Vector3(-0.4, 0.3, 0.7)
    const x = impulseRow(a, b, ra, rb, t),
      y = impulseRow(a, b, ra, rb, u)
    const first = { ...a, velocity: a.velocity.clone(), spin: a.spin.clone() }
    const second = { ...b, velocity: b.velocity.clone(), spin: b.spin.clone() }
    const left = impulseRow(first, second, ra, rb, t),
      right = impulseRow(first, second, ra, rb, u)
    for (const [p, q] of [
      [1, 0.5],
      [2, 0],
      [2, -3],
      [-0.1, 4],
      [0, 0],
      [0, 0],
    ]) {
      assert.equal(x.applyPair(p, y, q), Math.max(left.apply(p), right.apply(q)))
      for (const key of ['velocity', 'spin'] as const) {
        assert.deepEqual(a[key], first[key])
        assert.deepEqual(b[key], second[key])
      }
      assert.equal(x.total(), p)
      assert.equal(y.total(), q)
    }
  }
})
