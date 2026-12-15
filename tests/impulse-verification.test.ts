import { refineFriction } from '../src/physics/friction-block.js'
import { frictionImpacts, oblique } from '../verification/friction.js'
import { normalGroups, refineNormals } from '../src/physics/normal-block.js'
import { impactAudit } from '../src/physics/impact-audit.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { constraint, impulseRow } from '../src/physics/impulse.js'
import { sphere, centralImpacts } from '../verification/central.js'

// Exercise the exact-real obligations in verification/contact.py against
// the native floating-point impulse code, including its resting threshold.
test('central impacts conserve momentum, match restitution and never add energy', () => {
  for (const { ma, mb, va, vb, e, x, y, resolve } of centralImpacts()) {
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

test('normal block releases tensile rows and activates closing contacts', () => {
  for (const sign of [-1, 1]) {
    const body = sphere(1, -1),
      wall = sphere(Infinity, 0)
    body.velocity.y = sign * 0.25
    const first = constraint(body, wall, new Vector3(), new Vector3(1, 0, 0), 0, 0, 0)
    const second = constraint(body, wall, new Vector3(), new Vector3(sign * 0.8, 0.6, 0), 0, 0, 0)
    if (sign > 0) second.normal.apply(0.1)
    assert.ok(refineNormals([first, second]))
    assert.ok(Math.abs(body.velocity.x) < 1e-12)
    assert.ok(Math.abs(body.velocity.y - Math.max(0, sign * 0.25)) < 1e-12)
    assert.ok(first.normal.total() > 0)
    assert.equal(second.normal.total() > 0, sign < 0)
  }
})

test('normal blocks account for rotation, endpoint reversal and separate piles on one floor', () => {
  const moving = { ...sphere(2, 0), radius: 0 },
    floor = sphere(Infinity, 0)
  moving.velocity.y = -4
  moving.spin.z = 1
  const normal = new Vector3(0, 1, 0)
  const first = constraint(moving, floor, new Vector3(-1, 0, 0), normal, 0, 0, 0)
  const second = constraint(floor, moving, new Vector3(1, 0, 0), normal.clone().negate(), 0, 0, 0)
  const sliding = constraint(sphere(1, 0), floor, new Vector3(), normal, 0.5, 0, 0)
  const groups = normalGroups([first, sliding, second])
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[0], [first, second])
  assert.deepEqual(groups[1], [sliding])
  assert.ok(refineNormals(groups[0]))
  assert.ok(moving.velocity.length() < 1e-12)
  assert.ok(moving.spin.length() < 1e-12)
  assert.ok(Math.abs(first.normal.total() + second.normal.total() - 8) < 1e-12)
})

test('singular normal blocks decline without applying partial corrections', () => {
  const a = sphere(1, -1),
    b = sphere(1, 0)
  const row = (mu: number) => constraint(a, b, new Vector3(), new Vector3(1, 0, 0), mu, 0, 0)
  const first = row(0)
  first.normal.apply(0.1)
  assert.equal(refineNormals([first, row(0)]), false)
  assert.equal(refineNormals([first, row(1)]), false)
  assert.equal(first.normal.total(), 0.1)
  assert.equal(a.velocity.x, -0.9)
  assert.equal(b.velocity.x, -0.1)
})

test('a branching normal system stays sparse and reaches common speed', () => {
  const bodies = Array.from({ length: 511 }, (_, i) => sphere(1, Math.floor(Math.log2(i + 1))))
  const mean = bodies.reduce((sum, b) => sum + b.velocity.x, 0) / bodies.length
  const rows = bodies
    .slice(1)
    .map((b, i) => constraint(bodies[i >> 1], b, new Vector3(), new Vector3(1, 0, 0), 0, 0, 0))
  const stats = { peakFactorEntries: 0 }
  const groups = normalGroups(rows)
  assert.equal(groups.length, 1)
  assert.ok(refineNormals(groups[0], stats))
  assert.ok(stats.peakFactorEntries < 3 * rows.length)
  for (const body of bodies) assert.ok(Math.abs(body.velocity.x - mean) < 1e-10)
})

test('dense shared endpoints decline sparse factorization without mutating velocities', () => {
  const center = sphere(1, -1)
  const rows = Array.from({ length: 256 }, () =>
    constraint(center, sphere(1, 0), new Vector3(), new Vector3(1, 0, 0), 0, 0, 0),
  )
  const stats = { peakFactorEntries: 0 }
  assert.equal(refineNormals(rows, stats), false)
  assert.equal(stats.peakFactorEntries, 0)
  assert.equal(center.velocity.x, -1)
  assert.ok(rows.every((row) => row.normal.total() === 0))
})

test('friction opposes final slip across inertia ratios, sliding and sticking', () => {
  for (const { mu, vy, vz, iy, iz, impulse, spin, velocity, report } of frictionImpacts()) {
    assert.equal(report.violations, 0, JSON.stringify(report.firstViolation))
    const sy = velocity.y - spin.z,
      sz = velocity.z + spin.y
    const slip = Math.hypot(sy, sz)
    const required = Math.hypot(vy / (1 + iz), vz / (1 + iy))
    if (required <= 2 * mu) assert.ok(slip < 1e-9)
    else {
      assert.ok(slip > 0)
      assert.ok(Math.abs(impulse.y + (2 * mu * sy) / slip) < 1e-9)
      assert.ok(Math.abs(impulse.z + (2 * mu * sz) / slip) < 1e-9)
    }
  }
})

test('audit catches unused friction even when the cone and energy checks pass', () => {
  const { report } = oblique(2, 4, 3, 4, 2, true)
  assert.deepEqual(report.failures, { frictionWork: 1 })
})

test('normal refinement rejects cross-contact and angular friction coupling before mutation', () => {
  for (const angular of [true, false]) {
    const a = { ...sphere(1, -1), radius: 0 },
      floor = sphere(Infinity, 0)
    const n = new Vector3(1, 0, 0)
    const first = constraint(a, floor, new Vector3(-1, 0, 0), n, 0.5, 0, 0)
    const point = new Vector3(0, 1, 0)
    const second = constraint(a, floor, point, angular ? n : new Vector3(0, 1, 0), 0, 0, 0)
    assert.equal(refineNormals([first, second]), false)
    assert.equal(refineNormals([second, first]), false)
    assert.equal(a.velocity.x, -1)
    assert.equal(a.spin.length(), 0)
    assert.equal(first.normal.total(), 0)
    assert.equal(second.normal.total(), 0)
  }
})

test('singular and over-budget friction solves leave all accumulated impulses and motion intact', () => {
  const a = sphere(1, -1),
    b = sphere(1, 0)
  a.velocity.y = 2
  const row = () => constraint(a, b, new Vector3(), new Vector3(1, 0, 0), 0.5, 0, 0)
  const first = row()
  first.normal.apply(0.1)
  const second = row()
  assert.equal(refineFriction([first, second]), false)
  const stats = { peakFrictionEntries: 0, frictionBudgetHits: 0 }
  assert.equal(refineFriction([first, ...Array.from({ length: 24 }, row)], stats), false)
  assert.deepEqual(stats, { peakFrictionEntries: 0, frictionBudgetHits: 1 })
  assert.equal(first.normal.total(), 0.1)
  assert.equal(second.normal.total(), 0)
  assert.equal(a.velocity.x, -0.9)
  assert.equal(a.velocity.y, 2)
  assert.equal(b.velocity.x, -0.1)
  assert.equal(a.spin.length(), 0)
})

test('dependent hard locks require consistent targets before motion changes', () => {
  const a = sphere(1, -1),
    b = sphere(1, 0),
    c = sphere(1, 1)
  function lock(x: typeof a, y: typeof a, target = 0) {
    return {
      normal: impulseRow(x, y, new Vector3(), new Vector3(), new Vector3(1, 0, 0)),
      bilateral: true,
      compliance: 0,
      target,
    }
  }
  const chain = [lock(a, b), lock(b, c), lock(c, a, 0.25)]
  assert.equal(refineNormals(chain), false)
  assert.deepEqual(
    chain.map((r) => r.normal.total()),
    [0, 0, 0],
  )
  assert.deepEqual(
    [a, b, c].map((body) => body.velocity.x),
    [-1, 0, 1],
  )
  chain[2].target = 0
  assert.ok(refineNormals(chain))
  for (const row of chain) assert.ok(Math.abs(row.normal.speed()) < 1e-12)
  for (const body of [a, b, c]) assert.ok(Math.abs(body.velocity.x) < 1e-12)
})

test('a compliant link between two contacts preserves the response in either order', () => {
  for (const reverse of [false, true]) {
    const bodies = [3, 0, 0, 0, -3].map((v) => sphere(1, v))
    const [a, b, c, d, e] = bodies
    a.velocity.y = 1
    e.velocity.y = -1
    const zero = new Vector3(),
      axis = new Vector3(1, 0, 0)
    const contacts = [constraint(b, a, zero, axis, 0.5, 0, 0), constraint(e, d, zero, axis, 0.5, 0, 0)]
    const links = [b, d].map((body) => ({
      normal: impulseRow(body, c, zero, zero, axis),
      target: 0,
      compliance: 1,
      bilateral: true,
    }))
    assert.ok(refineFriction(reverse ? contacts.reverse() : contacts, undefined, links))
    // Symmetry fixes the center. Each end pair sticks and shares
    // momentum with a unit compliance impulse opposing its speed.
    // Each sphere contributes 1 + 2.5 to inverse tangential mass.
    const transverse = [6 / 7, 1 / 7, 0, -1 / 7, -6 / 7]
    for (const [i, body] of bodies.entries()) {
      const sign = Math.sign(2 - i)
      assert.ok(Math.abs(body.velocity.x - sign) < 1e-9)
      assert.ok(Math.abs(body.velocity.y - transverse[i]) < 1e-9)
    }
  }
})

test('a moving hub couples many independent contacts without a dense matrix', () => {
  const center = { ...sphere(1, 0), radius: 0 }
  const leaves = Array.from({ length: 32 }, () => ({ ...sphere(1, -33), radius: 0 }))
  const contacts = leaves.map((body) => {
    body.velocity.y = 1
    return constraint(body, center, new Vector3(), new Vector3(1, 0, 0), 0.5, 0, 0)
  })
  const stats = { peakFrictionEntries: 0, frictionBudgetHits: 0 }
  assert.ok(refineFriction(contacts, stats))
  assert.equal(stats.frictionBudgetHits, 0)
  assert.ok(stats.peakFrictionEntries < 40 * 3 * leaves.length)
  for (const body of [center, ...leaves]) {
    assert.ok(Math.abs(body.velocity.x + 32) < 1e-10)
    assert.ok(Math.abs(body.velocity.y - 32 / 33) < 1e-10)
  }
})

test('a contact between two shared bodies transmits normal and tangential impulses across both groups', () => {
  for (const slope of [0.25, 2]) {
    const body = (speed: number) => {
      const b = { ...sphere(1, speed), radius: 0 }
      b.velocity.y = slope * speed
      return b
    }
    const left = body(2),
      right = body(1)
    const connect = (a: typeof left, b: typeof left) =>
      constraint(a, b, new Vector3(), new Vector3(1, 0, 0), 0.5, 0, 0)
    const links = [connect(right, left)]
    const bodies = [left, right]
    for (let i = 0; i < 16; i++) {
      const fast = body(3),
        slow = body(0)
      links.push(connect(left, fast), connect(slow, right))
      bodies.push(fast, slow)
    }
    const before = bodies.map((b) => b.velocity.x)
    assert.ok(refineFriction(links))
    for (const [i, b] of bodies.entries()) {
      const tangent = slope * before[i] + Math.min(slope, 0.5) * (1.5 - before[i])
      assert.ok(Math.abs(b.velocity.x - 1.5) < 1e-9)
      assert.ok(Math.abs(b.velocity.y - tangent) < 1e-9)
    }
  }
})
