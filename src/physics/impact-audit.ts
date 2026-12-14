import { Vector3 } from 'three'
import type { Body } from './native.js'
import type { Manifold } from './contact.js'

type State = Pick<
  Body,
  'velocity' | 'spin' | 'position' | 'inverse' | 'invInertia' | 'invMass' | 'radius'
> & {
  instance: { name: string; drive?: unknown }
}
type Metric = 'momentum' | 'energyGain' | 'normalSpeed' | 'angularImpulse'
type Event = { pair: [string, string]; tick: number; substep: number; subdivision: number }
type Failure = Event & { metric: Metric; error: number | null; tolerance: number | null }
type Report = {
  checked: number
  skipped: { coupled: number; manifold: number; driven: number; friction: number }
  momentumChecks: number
  violations: number
  firstViolation?: Failure
}

// Read physical quantities independently from the impulse rows. The moment
// arm stays fixed throughout the velocity solve even if penetration
// correction has already translated the centers.
function observe(body: State, point: Vector3, normal: Vector3, sign: number) {
  const arm = body.radius
    ? normal.clone().multiplyScalar(sign * body.radius)
    : point.clone().sub(body.position)
  return () => {
    const velocity = new Vector3().crossVectors(body.spin, arm).add(body.velocity)
    const momentum = body.invMass ? body.velocity.clone().divideScalar(body.invMass) : new Vector3()
    const spin = body.spin.clone().applyQuaternion(body.inverse)
    const angular = body.invMass
      ? spin.divide(body.invInertia).applyQuaternion(body.inverse.clone().invert())
      : new Vector3()
    return {
      velocity,
      momentum,
      angular,
      arm,
      energy: (body.velocity.dot(momentum) + body.spin.dot(angular)) / 2,
    }
  }
}

export function impactAudit() {
  const report: Report = {
    checked: 0,
    skipped: { coupled: 0, manifold: 0, driven: 0, friction: 0 },
    momentumChecks: 0,
    violations: 0,
  }
  const participants = new Set<State>()
  const coupled = new Set<State>()
  const pending: { a: State; b: State; check: () => void }[] = []
  let clock: Omit<Event, 'pair'>
  function register(body: State) {
    if (!body.invMass) return
    if (participants.has(body)) coupled.add(body)
    participants.add(body)
  }
  function record(
    a: State,
    b: State,
    contact: Manifold,
    mu: number,
    restitution: number,
    threshold: number,
  ) {
    register(a)
    register(b)
    if (contact.points.length !== 1) {
      report.skipped.manifold++
      return
    }
    if (a.instance.drive || b.instance.drive) {
      report.skipped.driven++
      return
    }
    // A sphere's normal goes through its center. Tangential impulse
    // cannot change normal speed when every moving body is spherical.
    if (mu && ((a.invMass && !a.radius) || (b.invMass && !b.radius))) {
      report.skipped.friction++
      return
    }
    const readA = observe(a, contact.points[0], contact.n, -1),
      readB = observe(b, contact.points[0], contact.n, 1)
    const beforeA = readA(),
      beforeB = readB()
    const n = contact.n.clone()
    const approach = beforeA.velocity.clone().sub(beforeB.velocity).dot(n)
    const expected = approach >= 0 ? approach : approach < -threshold ? -approach * restitution : 0
    function test(metric: Metric, error: number, scale: number) {
      const tolerance = 1e-9 * Math.max(1, scale)
      if (Number.isFinite(error) && Number.isFinite(tolerance) && error <= tolerance) return
      report.violations++
      report.firstViolation ??= {
        ...clock,
        pair: [a.instance.name, b.instance.name],
        metric,
        error: Number.isFinite(error) ? error : null,
        tolerance: Number.isFinite(tolerance) ? tolerance : null,
      }
    }
    function angular(before: ReturnType<typeof readA>, after: ReturnType<typeof readA>) {
      const delta = after.angular.clone().sub(before.angular)
      const torque = before.arm.clone().cross(after.momentum.clone().sub(before.momentum))
      const scale =
        before.angular.length() +
        after.angular.length() +
        before.arm.length() * (before.momentum.length() + after.momentum.length())
      test('angularImpulse', delta.distanceTo(torque), scale)
    }
    pending.push({
      a,
      b,
      check() {
        report.checked++
        const afterA = readA(),
          afterB = readB()
        if (a.invMass && b.invMass) {
          report.momentumChecks++
          const initial = beforeA.momentum.clone().add(beforeB.momentum)
          test(
            'momentum',
            initial.distanceTo(afterA.momentum.clone().add(afterB.momentum)),
            beforeA.momentum.length() + beforeB.momentum.length(),
          )
        }
        if (a.invMass) angular(beforeA, afterA)
        if (b.invMass) angular(beforeB, afterB)
        const energy = beforeA.energy + beforeB.energy
        test('energyGain', afterA.energy + afterB.energy - energy, energy)
        const actual = afterA.velocity.sub(afterB.velocity).dot(n)
        test(
          'normalSpeed',
          Math.abs(actual - expected),
          beforeA.velocity.length() + beforeB.velocity.length(),
        )
      },
    })
  }
  return {
    begin(tick: number, substep: number, subdivision: number) {
      clock = { tick, substep, subdivision }
      participants.clear()
      coupled.clear()
      pending.length = 0
    },
    record,
    finish() {
      for (const { a, b, check } of pending) {
        if (coupled.has(a) || coupled.has(b)) report.skipped.coupled++
        else check()
      }
    },
    snapshot: () => structuredClone(report),
  }
}
export type ImpactReport = Report
