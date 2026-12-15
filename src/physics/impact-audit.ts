import type { RotationAxis } from './rotation-axis.js'
import type { ImpactSink } from './impact-log.js'
import { freezeGeometry, type ContactGeometry } from './geometry-certificate.js'
import type { Assembly } from './assembly-certificate.js'
import { spinMomentum } from './impulse.js'
import { atSpeed, type Restitution } from './restitution.js'
import type { SweepHit, SweepSample } from './rigid-crossing.js'
import { Vector3 } from 'three'
import type { Body } from './native.js'
import type { Manifold } from './contact.js'

type State = Pick<
  Body,
  'velocity' | 'spin' | 'orientation' | 'position' | 'inverse' | 'invInertia' | 'invMass' | 'radius'
> & {
  spinAxis?: Vector3
  instance: { name: string; drive?: unknown } & Partial<
    Pick<Body['instance'], 'config' | 'half' | 'assembly'>
  >
}
type Metric =
  | 'momentum'
  | 'linearImpulse'
  | 'energyGain'
  | 'normalSpeed'
  | 'angularImpulse'
  | 'normalImpulse'
  | 'frictionCone'
  | 'frictionWork'
  | 'missingImpulse'
type Event = {
  pair: [string, string]
  tick: number
  substep: number
  subdivision: number
  point?: number
  body?: string
}
export type ContactSample = Event & {
  point: number
  normal: number[]
  before: number[]
  after: number[]
  impulse: number[]
  mu: number
  restitution: number
  threshold: number
}
export type BodyReading = {
  velocity: number[]
  spin: number[]
  momentum: number[]
  angular: number[]
}
export type ContactEnd = {
  rotationAxis?: RotationAxis
  reactionKgMm2S?: number[]
  owner?: string
  memberArm?: number[]
  inertia?: {
    mass: number
    shape: Body['instance']['config']['shape']
    dimensions: number[]
    orientation: number[]
  }
  arm: number[]
  dynamic: boolean
  before: BodyReading
  after: BodyReading
}
export type ContactDetails = (
  inertia?: boolean,
  assemblies?: Record<string, Assembly>,
) => [ContactEnd, ContactEnd]
export type ContactSink = ((
  sample: ContactSample,
  details: ContactDetails,
  sweep?: SweepSample,
  geometry?: () => ContactGeometry,
) => void) & { geometryTick?: number }
type Failure = Event & { metric: Metric; error: number | null; tolerance: number | null }
export type ImpactReport = {
  checked: number
  points: number
  multiPoint: number
  coupled: number
  bodyChecks: number
  momentumChecks: number
  energyChecks: number
  drivenGroups: number
  failures: Partial<Record<Metric, number>>
  violations: number
  firstViolation?: Failure
}

export function rigidState(
  body: Pick<State, 'invMass' | 'velocity' | 'spin' | 'inverse' | 'invInertia'>,
) {
  const momentum = body.invMass ? body.velocity.clone().divideScalar(body.invMass) : new Vector3()
  const angular = body.invMass
    ? spinMomentum(body, body.spin.clone().applyQuaternion(body.inverse)).applyQuaternion(
        body.inverse.clone().invert(),
      )
    : new Vector3()
  return { momentum, angular, energy: (body.velocity.dot(momentum) + body.spin.dot(angular)) / 2 }
}

function reading(body: State, measured = rigidState(body)): BodyReading {
  return {
    velocity: body.velocity.toArray(),
    spin: body.spin.toArray(),
    momentum: measured.momentum.toArray(),
    angular: measured.angular.toArray(),
  }
}

type Account = {
  initial?: BodyReading
  body: State
  event: Event
  before: ReturnType<typeof rigidState>
  net: Vector3
  torque: Vector3
  impulseScale: number
  angularScale: number
  neighbors: Account[]
  driven: boolean
  supported: boolean
  contacts: number
}

// Freeze the arm before penetration correction changes the centers.
function endpoint(
  body: State,
  account: Account | undefined,
  point: Vector3,
  normal: Vector3,
  sign: number,
  part: State,
) {
  const memberArm = body.instance.assembly ? point.clone().sub(part.position) : undefined
  const arm = body.radius
    ? normal.clone().multiplyScalar(-sign * body.radius)
    : point.clone().sub(body.position)
  return {
    details(inertia = false): ContactEnd {
      const after = reading(body)
      const end: ContactEnd = {
        ...(body.instance.assembly ? { owner: body.instance.name } : {}),
        arm: arm.toArray(),
        dynamic: !!account,
        ...(body.instance.config?.type === 'dynamic' && body.instance.config.rotationAxis
          ? { rotationAxis: body.instance.config.rotationAxis }
          : {}),
        before: account?.initial ?? after,
        after,
      }
      if (inertia && account) {
        if (memberArm) end.memberArm = memberArm.toArray()
        const { config, half } = body.instance
        if (config?.type !== 'dynamic' || !half)
          throw Error('Missing collider properties for contact inertia')
        end.inertia = {
          mass: config.mass,
          shape: config.shape,
          dimensions: half.toArray().map((x) => 2 * x),
          orientation: body.orientation.toArray(),
        }
      }
      return end
    },
    velocity: () => new Vector3().crossVectors(body.spin, arm).add(body.velocity),
    apply(impulse: Vector3) {
      if (!account) return
      account.net.addScaledVector(impulse, sign)
      account.torque.addScaledVector(arm.clone().cross(impulse), sign)
      account.impulseScale += impulse.length()
      account.angularScale += arm.length() * impulse.length()
    },
  }
}

export function impactAudit(
  onContact?: ContactSink,
  lookup?: (root: number) => Assembly,
  onImpact?: ImpactSink,
) {
  const report: ImpactReport = {
    checked: 0,
    points: 0,
    multiPoint: 0,
    coupled: 0,
    bodyChecks: 0,
    momentumChecks: 0,
    energyChecks: 0,
    drivenGroups: 0,
    failures: {},
    violations: 0,
  }
  const accounts = new Map<State, Account>()
  const pending: Array<() => void> = []
  let split: SweepHit | undefined
  let fraction = 0,
    seconds = 0
  let clock: Pick<Event, 'tick' | 'substep' | 'subdivision'>
  function test(event: Event, metric: Metric, error: number, scale: number) {
    const tolerance = 1e-9 * Math.max(1, scale)
    if (Number.isFinite(error) && Number.isFinite(tolerance) && error <= tolerance) return
    report.violations++
    report.failures[metric] = (report.failures[metric] ?? 0) + 1
    report.firstViolation ??= {
      ...event,
      metric,
      error: Number.isFinite(error) ? error : null,
      tolerance: Number.isFinite(tolerance) ? tolerance : null,
    }
  }
  function register(body: State, other: State, event: Event) {
    if (!body.invMass) return
    let account = accounts.get(body)
    if (!account) {
      const before = rigidState(body)
      account = {
        initial: onContact ? reading(body, before) : undefined,
        body,
        event,
        before,
        net: new Vector3(),
        torque: new Vector3(),
        impulseScale: 0,
        angularScale: 0,
        neighbors: [],
        driven: false,
        supported: false,
        contacts: 0,
      }
      accounts.set(body, account)
    }
    account.driven ||= !!other.instance.drive
    account.supported ||= !other.invMass
    account.contacts++
    return account
  }
  function record(
    a: State,
    b: State,
    contact: Manifold,
    mu: number,
    law: Restitution,
    threshold: number,
    colliderA?: Body,
    colliderB?: Body,
  ) {
    const partA = colliderA ?? a,
      partB = colliderB ?? b
    const geometry =
      onContact?.geometryTick === clock.tick &&
      colliderA &&
      colliderB &&
      !colliderA.instance.contactMesh &&
      !colliderB.instance.contactMesh
        ? freezeGeometry(colliderA, colliderB, contact.overlap)
        : undefined
    const event: Event = { ...clock, pair: [partA.instance.name, partB.instance.name] }
    const left = register(a, b, event),
      right = register(b, a, event)
    if (left && right) {
      left.neighbors.push(right)
      right.neighbors.push(left)
    }
    // Report the resultant once per manifold, including a center of
    // pressure weighted by each point's compressive impulse.
    const resultant = onImpact
      ? { impulse: new Vector3(), center: new Vector3(), load: 0, closing: 0 }
      : undefined
    const receipts: Array<() => Vector3> = []
    const n = contact.n.clone()
    const points = contact.points.map((point, index) => {
      const x = endpoint(a, left, point, n, 1, partA),
        y = endpoint(b, right, point, n, -1, partB)
      const va = x.velocity(),
        vb = y.velocity()
      const scale = va.length() + vb.length()
      const approach = va.sub(vb).dot(n)
      const restitution = atSpeed(law, -approach)
      const target = approach < -threshold ? -approach * restitution : 0
      return () => {
        const at = { ...event, point: index }
        const impulse = receipts[index]?.()
        if (!impulse) {
          test(at, 'missingImpulse', 1, 1)
          return
        }
        x.apply(impulse)
        y.apply(impulse)
        const load = impulse.dot(n)
        if (resultant) {
          resultant.impulse.add(impulse)
          if (load > 0) {
            resultant.load += load
            resultant.center.addScaledVector(point, load)
            resultant.closing = Math.max(resultant.closing, -approach)
          }
        }
        const tangent = impulse.clone().addScaledVector(n, -load)
        const budget = mu * Math.max(0, load)
        test(at, 'normalImpulse', -load, impulse.length())
        test(at, 'frictionCone', tangent.length() - budget, impulse.length())
        // A point with no load may separate faster than its target because
        // another point on the same body carries the reaction.
        const relative = x.velocity().sub(y.velocity())
        // Snapshot before removing the normal component to compute slip.
        onContact?.(
          {
            ...at,
            pair: [...at.pair],
            normal: n.toArray(),
            before: va.toArray(),
            after: relative.toArray(),
            impulse: impulse.toArray(),
            mu,
            restitution,
            threshold,
          },
          (inertia, assemblies) => {
            if (inertia && assemblies && lookup)
              for (const { instance } of [a, b])
                if (instance.assembly) assemblies[instance.name] ??= lookup(instance.assembly.root)
            return [x.details(inertia), y.details(inertia)]
          },
          split?.first === partA && split.second === partB ? split.sample : undefined,
          geometry ? () => geometry(point) : undefined,
        )
        const speed = relative.dot(n)
        if (budget > 0) {
          // Coulomb friction minimizes the dot product with final slip over
          // the impulse disk. Sticking gives zero slip, sliding uses the rim.
          const slip = relative.addScaledVector(n, -speed)
          const slipSpeed = slip.length()
          test(
            at,
            'frictionWork',
            budget * slipSpeed + tangent.dot(slip),
            budget * Math.max(scale, slipSpeed),
          )
        }
        const error = load > 1e-11 ? Math.abs(speed - target) : Math.max(0, target - speed)
        test(at, 'normalSpeed', error, scale)
      }
    })
    pending.push(() => {
      report.checked++
      report.points += points.length
      if (points.length > 1) report.multiPoint++
      if ((left?.contacts ?? 0) > 1 || (right?.contacts ?? 0) > 1) report.coupled++
      for (const check of points) check()
      if (resultant && resultant.load > 0)
        onImpact!({
          ...clock,
          fraction,
          seconds,
          pair: [
            colliderA?.instance.owner ?? a.instance.name,
            colliderB?.instance.owner ?? b.instance.name,
          ],
          colliders: [...event.pair],
          normal: n.toArray(),
          pointMm: resultant.center.divideScalar(resultant.load).toArray(),
          impulseComponents: 'full',
          impulseKgMmS: resultant.impulse.toArray(),
          normalImpulseKgMmS: resultant.load,
          closingMmS: resultant.closing,
          points: points.length,
        })
    })
    return receipts
  }
  // A fixed plane does not couple otherwise independent bodies. Only
  // dynamic neighbors can exchange momentum through the same solve.
  function checkGroup(start: Account) {
    const stack = [start]
    accounts.delete(start.body)
    let supported = false,
      driven = false,
      initial = 0,
      final = 0,
      scale = 0
    const change = new Vector3()
    while (stack.length) {
      const entry = stack.pop()!
      const { body, before, net, torque } = entry
      const after = rigidState(body)
      const delta = after.momentum.clone().sub(before.momentum)
      const event = { ...entry.event, body: body.instance.name }
      report.bodyChecks++
      test(event, 'linearImpulse', delta.distanceTo(net), before.momentum.length() + entry.impulseScale)
      // The world constraint supplies reaction torque on the locked axes.
      const residual = after.angular.sub(before.angular).sub(torque)
      test(
        event,
        'angularImpulse',
        body.spinAxis ? Math.abs(residual.dot(body.spinAxis)) : residual.length(),
        before.angular.length() + entry.angularScale,
      )
      change.add(delta)
      scale += before.momentum.length()
      initial += before.energy
      final += after.energy
      supported ||= entry.supported
      driven ||= entry.driven
      for (const next of entry.neighbors) if (accounts.delete(next.body)) stack.push(next)
    }
    if (!supported) {
      report.momentumChecks++
      test(start.event, 'momentum', change.length(), scale)
    }
    if (driven) report.drivenGroups++
    else {
      report.energyChecks++
      test(start.event, 'energyGain', final - initial, initial)
    }
  }
  return {
    begin(
      tick: number,
      substep: number,
      subdivision: number,
      hit?: SweepHit,
      tickFraction = 0,
      time = 0,
    ) {
      fraction = tickFraction
      seconds = time
      split = hit
      clock = { tick, substep, subdivision }
      accounts.clear()
      pending.length = 0
    },
    record,
    finish() {
      for (const check of pending) check()
      for (const account of accounts.values()) checkGroup(account)
      pending.length = 0
    },
    firstViolation: () => report.firstViolation && structuredClone(report.firstViolation),
    snapshot: () => structuredClone(report),
  }
}
