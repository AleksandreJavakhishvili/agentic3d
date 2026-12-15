import { meshContact } from './mesh-contact.js'
import { solverTime } from './solver-time.js'
import { projectionCounters } from './joint-residual.js'
import { nativeJoints } from './native-joints.js'
import { colliderGroups, compoundMass } from './compound.js'
import { pairRestitution, atSpeed } from './restitution.js'
import { sphereContact } from './sphere-contact.js'
import { rigidCrossings, type SweepHit } from './rigid-crossing.js'
import { refineFriction } from './friction-block.js'
import { normalGroups, refineNormals } from './normal-block.js'
import { impactAudit } from './impact-audit.js'
import { clothSystem } from './native-cloth.js'
import { canCollide } from './layers.js'
import { makeSweep } from './broadphase.js'
import { cylinderPair } from './cylinder-pair.js'
import { boxContact } from './box-contact.js'
import { boxCylinder } from './box-cylinder.js'
import {
  constraint,
  impulseRow,
  massProperties,
  inverseInertiaBound,
  torque,
  bodyProperties,
  spinMomentum,
  shortArcSpin,
  angularVelocity,
} from './impulse.js'
import type { Manifold } from './contact.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { PhysicsBackend, PhysicsInput } from '../physics.js'

type Instance = PhysicsInput['instances'][number]
function makeBody(instance: Instance, aggregate = false) {
  const { center, position, rotation, half, config } = instance
  const dynamic = config.type === 'dynamic'
  return {
    instance,
    enabled: true,
    groups: instance.groups,
    ...(aggregate ? bodyProperties(instance) : massProperties(config, half)),
    acceleration: new Vector3(),
    moment: undefined as Vector3 | undefined,
    travel: new Vector3(),
    position: (aggregate ? instance.assembly!.center : center)
      .clone()
      .applyQuaternion(rotation)
      .add(position),
    orientation: rotation.clone(),
    inverse: rotation.clone().invert(),
    velocity: dynamic ? new Vector3(...config.velocity) : new Vector3(),
    spin: dynamic ? new Vector3(...config.angularVelocity) : new Vector3(),
  }
}
export type Body = ReturnType<typeof makeBody>
function contact(a: Body, b: Body, includePoints = true, supportGap = 0): Manifold | undefined {
  if (b.instance.contactMesh) return meshContact(a, b)
  if (a.instance.contactMesh) {
    const hit = meshContact(b, a)
    if (hit) hit.n.negate()
    return hit
  }
  if (a.radius || b.radius) {
    const [sphere, other] = a.radius ? [a, b] : [b, a]
    const c = sphereContact(sphere.position, sphere.radius, other)
    if (!c) return
    const point = sphere.position.clone().addScaledVector(c.n, -sphere.radius)
    return { n: a.radius ? c.n : c.n.negate(), overlap: c.overlap, points: [point] }
  }
  if (!a.cylinder) return b.cylinder ? boxCylinder(a, b) : boxContact(a, b, includePoints, supportGap)
  if (b.cylinder) return cylinderPair(a, b)
  const hit = boxCylinder(b, a)
  if (hit) hit.n.negate()
  return hit
}

// Refine a bracketed crossing on the same manifold tolerance as the solver.
// A substep with separated endpoints does not provide a contact bracket.
function locateContact(at: (fraction: number) => Manifold | undefined) {
  let manifold = at(1)
  if (!manifold) return
  const initial = at(0)
  if (initial) return { u: 0, manifold: initial }
  let low = 0,
    high = 1
  for (let j = 0; j < 32; j++) {
    const mid = (low + high) / 2
    const candidate = at(mid)
    if (candidate) {
      high = mid
      manifold = candidate
    } else low = mid
  }
  return { u: high, manifold }
}

// Free rotation preserves angular momentum in world space. A midpoint
// estimate lets a nonuniform body tumble about a changing angular velocity.
function rotate(b: Body, h: number, applied?: number[]) {
  const speed = b.spin.length()
  if (applied) b.spin.toArray(applied)
  if (!speed) return
  const delta = new Quaternion().setFromAxisAngle(b.spin.clone().divideScalar(speed), speed * h)
  if (b.radius || b.spinAxis) {
    b.orientation.premultiply(delta).normalize()
  } else {
    const momentum = spinMomentum(b, b.spin.clone().applyQuaternion(b.inverse)).applyQuaternion(
      b.orientation,
    )
    // Keep the half turn on the integrated arc even when a fast
    // non-CCD body turns by more than π in one solver interval.
    const mid =
      speed * h >= Math.PI
        ? delta
            .setFromAxisAngle(b.spin.clone().divideScalar(speed), (speed * h) / 2)
            .multiply(b.orientation)
        : b.orientation.clone().slerp(delta.multiply(b.orientation), 0.5)
    const spin = angularVelocity(
      b,
      momentum.clone().applyQuaternion(mid.clone().invert()),
    ).applyQuaternion(mid)
    if (applied) spin.toArray(applied)
    const angle = spin.length() * h
    b.orientation.premultiply(delta.setFromAxisAngle(spin.normalize(), angle)).normalize()
    angularVelocity(
      b,
      b.spin.copy(momentum).applyQuaternion(b.orientation.clone().invert()),
    ).applyQuaternion(b.orientation)
  }
  b.inverse.copy(b.orientation).invert()
}

export function advance(b: Body, h: number, applied?: number[]) {
  b.travel
    .copy(b.velocity)
    .multiplyScalar(h)
    .addScaledVector(b.acceleration, h * h * 0.5)
  b.position.add(b.travel)
  b.velocity.addScaledVector(b.acceleration, h)
  // Split the torque kick around the momentum-preserving rotation.
  if (b.moment) b.spin.addScaledVector(torque(b, b.moment), h / 2)
  rotate(b, h, applied)
  if (b.moment) b.spin.addScaledVector(torque(b, b.moment), h / 2)
}

function drive(
  b: Body,
  start: Quaternion,
  origin: Vector3,
  target: { rotation: Quaternion; position: Vector3 },
  u: number,
  dt: number,
) {
  // Evaluate the same constant angular speed used by the contact
  // velocity and arc bound, including rotations below the nlerp cutoff.
  if (u === 1) b.orientation.copy(target.rotation)
  else if (b.spin.lengthSq())
    b.orientation
      .setFromAxisAngle(b.spin.clone().normalize(), b.spin.length() * dt * u)
      .multiply(start)
      .normalize()
  else b.orientation.copy(start)
  b.inverse.copy(b.orientation).invert()
  b.travel.copy(b.position).negate()
  const offset = b.instance.center.clone().applyQuaternion(b.orientation)
  b.position.copy(origin).lerp(target.position, u).add(offset)
  b.travel.add(b.position)
  // Instantaneous velocity at the collider center is v + ω × r.
  b.velocity.subVectors(target.position, origin).divideScalar(dt)
  if (offset.lengthSq()) b.velocity.add(offset.crossVectors(b.spin, offset))
}

function transform(body: Body) {
  if (!body.invMass && !body.instance.drive) return body.instance.matrix.slice()
  const { center, scale } = body.instance
  const origin = body.position.clone().sub(center.clone().applyQuaternion(body.orientation))
  return new Matrix4().compose(origin, body.orientation, scale).toArray()
}

export const backend: PhysicsBackend = {
  name: 'agentic3d-rigid-v2',
  async create({
    instances,
    gravity,
    dt,
    contactTiming,
    motorStepLimit,
    cloth,
    joints,
    onContact,
    onImpact,
    onJointSolve,
    onJointResidual,
    auditSubsteps = 0,
  }) {
    const groups = onContact || onJointSolve ? colliderGroups(instances) : undefined
    const audit = auditSubsteps
      ? impactAudit(
          onContact,
          (root) => compoundMass(instances, root, groups!.get(instances[root].name)!)!,
          onImpact,
        )
      : undefined
    // Pushes transfer momentum through existing faces before drift.
    // Keep these receipts separate from integration certificates and stats.
    const pushLog = onImpact ? impactAudit(undefined, undefined, onImpact) : undefined
    let integrationStep = 0
    function beginAudit(
      target: ReturnType<typeof impactAudit>,
      subdivision: number,
      within: number,
      hit?: SweepHit,
    ) {
      const { tick, substep, fraction, seconds } = solverTime(
        integrationStep - 1,
        auditSubsteps,
        dt,
        within,
      )
      target.begin(tick, substep, subdivision, hit, fraction, seconds)
    }
    const bodies = instances.map((i) => makeBody(i)),
      moving = bodies.filter((b) => b.invMass)
    // Keep collision geometry separate from each assembly's one inertial state.
    const roots = instances.map((instance, i) =>
      instance.assembly?.root === i ? makeBody(instance, true) : bodies[i],
    )
    function carrier(b: Body) {
      return b.instance.assembly ? roots[b.instance.assembly.root] : b
    }
    const mobile = moving.filter((b) => b.instance.owner === b.instance.name).map(carrier)
    const pieces = new Map<Body, Body[]>()
    for (const b of moving)
      if (b.instance.assembly) {
        const root = carrier(b)
        if (!pieces.has(root)) pieces.set(root, [])
        pieces.get(root)!.push(b)
      }
    function place(b: Body, root: Body) {
      const part = b.instance.assembly!
      b.travel.copy(b.position).negate()
      b.position.copy(part.offset).applyQuaternion(root.orientation)
      b.velocity.crossVectors(root.spin, b.position).add(root.velocity)
      b.position.add(root.position)
      b.travel.add(b.position)
      b.orientation.copy(root.orientation).multiply(part.rotation)
      b.inverse.copy(b.orientation).invert()
      b.spin.copy(root.spin)
      b.acceleration.copy(root.acceleration)
      b.moment = root.moment
    }
    function sync() {
      for (const [root, children] of pieces) for (const child of children) place(child, root)
    }
    function translate(b: Body, n: Vector3, d: number) {
      const root = carrier(b)
      root.position.addScaledVector(n, d)
      if (root !== b) for (const child of pieces.get(root)!) child.position.addScaledVector(n, d)
    }
    const {
      sheets,
      contacts: clothContacts,
      selfContacts,
      step: stepCloth,
    } = clothSystem(cloth, bodies, sphereContact)
    const hasAngularContacts = mobile.some((b) => !b.radius)
    const fixed = bodies.filter((b) => !b.invMass)
    const stats = {
      ...projectionCounters,
      normalBlocks: 0,
      frictionBlocks: 0,
      peakFrictionEntries: 0,
      frictionBudgetHits: 0,
      peakFactorEntries: 0,
      velocityPasses: 0,
      velocityLimitHits: 0,
      substeps: 0,
      ...(motorStepLimit !== undefined && { motorExtraSteps: 0, motorRelaxedIntervals: 0 }),
      sphereSplits: 0,
      boxSplits: 0,
      cylinderSplits: 0,
      directPasses: 0,
      sweepPasses: 0,
      pairChecks: 0,
      narrowPhaseTests: 0,
    }
    const sweep = makeSweep(fixed, moving)
    const mounts = joints?.length
      ? nativeJoints(joints, roots, onJointSolve, stats, (b) =>
          b.instance.assembly
            ? (compoundMass(instances, b.instance.assembly.root, groups!.get(b.instance.name)!) ??
              undefined)
            : undefined,
        )
      : undefined
    const travelPredictor = mounts?.travel
    const crossings = rigidCrossings(fixed, moving, carrier, mounts?.excluded, contactTiming === 'entry')
    const driven = fixed.filter((b) => b.instance.drive)
    const g = new Vector3(...gravity)
    // Bound speculative support by free fall from rest over one integration
    // step. A CCD split on an unrelated body must not change this bound.
    const supportGap = 0.5 * g.length() * dt * dt
    const contacts = new Map<number, [string, string]>()
    const resting = new Map<number, [Body, Body]>()
    const pushed = new Set<Body>()
    type ContactRow = ReturnType<typeof constraint>
    function solveContacts(constraints: ContactRow[], supported: Set<Body>) {
      if (!constraints.length) return
      const limit = hasAngularContacts ? 256 : 32
      let pending: Set<ContactRow> | undefined
      function relax(rows: ContactRow[], passes: number, friction: boolean, omega = 1) {
        for (let i = 0; i < passes; i++) {
          let change = 0
          // Only allocate on the final main pass. Record which independent
          // groups still need work without perturbing settled piles.
          const track = friction && rows === constraints && i + 1 === passes
          if (track) pending = new Set()
          for (const solve of rows) {
            const delta = solve(friction, omega)
            if (track && !(delta < 1e-11)) pending!.add(solve)
            change = Math.max(change, delta)
          }
          if (friction) stats.velocityPasses++
          if (change < 1e-11) return true
        }
        return false
      }
      // Distribute the normal load before friction. Otherwise transient
      // slip at the first corner can torque an entire resting stack.
      if (supported.size) relax(constraints, Math.min(480, 18 * supported.size ** 2), false)
      if (relax(constraints, limit, true)) return
      const extra = Math.min(512, Math.floor(12288 / constraints.length))
      let exhausted = false
      for (const group of normalGroups(constraints)) {
        if (!group.some((row) => pending!.has(row))) continue
        const friction = group.some((row) => row.friction > 0)
        if (refineNormals(group, stats)) {
          stats.normalBlocks++
          // New normal loads change the friction disks. At least one
          // projection must run even if the additional pass budget is zero.
          if (friction) {
            if (!relax(group, Math.max(1, extra), true)) exhausted = true
            continue
          }
          if (
            group.every(
              ({ normal, target }) =>
                Math.abs(Math.max(0, normal.predict(target)) - normal.total()) < 1e-11,
            )
          )
            continue
        }
        if (friction && refineFriction(group, stats)) {
          stats.frictionBlocks++
          if (!relax(group, 4, true)) exhausted = true
          continue
        }
        // Over-relaxation is only valid here for frictionless groups.
        if (friction || !relax(group, extra, true, 1.7)) exhausted = true
      }
      if (exhausted) stats.velocityLimitHits++
    }
    function resolvePush() {
      if (pushLog) beginAudit(pushLog, 0, 0)
      const constraints: ReturnType<typeof constraint>[] = []
      const supported = new Set<Body>()
      // Spring and scripted impulses act at the start of the tick. Transfer
      // them across existing inelastic face contacts before ballistic drift.
      // A velocity solve after drift alone loses a little distance every tick.
      for (const [key, [a, b]] of resting) {
        if (!pushed.has(carrier(a)) && !pushed.has(carrier(b))) continue
        if (!a.enabled || !b.enabled || mounts?.excluded(a, b) || !canCollide(a.groups, b.groups))
          continue
        stats.pairChecks++
        stats.narrowPhaseTests++
        const c = contact(a, b, true, supportGap)
        if (!c || c.points.length < 3) continue
        contacts.set(key, [a.instance.name, b.instance.name].sort() as [string, string])
        const mu = (a.instance.config.friction + b.instance.config.friction) / 2
        const receipts = pushLog?.record(carrier(a), carrier(b), c, mu, 0, Infinity, a, b)
        for (const point of c.points)
          constraints.push(constraint(carrier(a), carrier(b), point, c.n, mu, 0, Infinity, receipts))
        supported.add(carrier(a))
        supported.add(carrier(b))
      }
      if (constraints.length) solveContacts(constraints, supported)
      pushLog?.finish()
    }
    type Gap = { a: Body; b: Body; n: Vector3; plane: number }
    // The same unilateral normal equations apply to translations. Use
    // temporary displacement vectors and zero lever arms so no momentum
    // is applied to the physical bodies during position correction.
    function closeGaps(gaps: Gap[], driving: Set<object>) {
      const zero = new Vector3()
      const copies = new Map<Body, Body>()
      function copy(body: Body) {
        let proxy = copies.get(body)
        if (!proxy) {
          proxy = { ...body, velocity: new Vector3(), spin: new Vector3() }
          copies.set(body, proxy)
        }
        return proxy
      }
      const rows = gaps.map(({ a, b, n, plane }) => {
        const depth = plane - (a.position.dot(n) - b.position.dot(n))
        return {
          normal: impulseRow(copy(a), copy(b), zero, zero, n),
          target: Math.abs(depth) < 1e-12 ? 0 : depth,
          compliance: 0,
          bilateral: false,
          driven: driving.has(a) || driving.has(b),
        }
      })
      for (const group of normalGroups(rows)) {
        if (group.some((row) => row.driven) && group.some((row) => row.target > 1e-7))
          refineNormals(group, stats)
      }
      for (const [body, proxy] of copies) if (body.invMass) body.position.add(proxy.velocity)
    }
    function integrate(
      h: number,
      externalLoads: boolean,
      subdivision: number,
      end: number,
      divisions: number,
    ) {
      resting.clear()
      travelPredictor?.predictTravel(h)
      stats.substeps++
      const drift =
        typeof onJointSolve === 'object' ? onJointSolve.driftAt?.(integrationStep - 1) : undefined
      for (const b of mobile) {
        if (!b.enabled) continue
        if (drift && mounts?.isLinked(b)) {
          const velocity = b.velocity.toArray()
          const spin: number[] = []
          advance(b, h, spin)
          drift.set(b.instance.name, {
            velocity,
            acceleration: b.acceleration.toArray(),
            spin,
          })
        } else advance(b, h)
      }
      travelPredictor?.restoreTravel(h)
      mounts?.project(h)
      sync()
      const constraints: ReturnType<typeof constraint>[] = []
      const supported = new Set<Body>()
      const resolved = new Set<number>()
      const gaps: Gap[] = []
      const rolling = new Map<Body, { normal: Vector3; velocity: Vector3; spin: Vector3 } | null>()
      const gravityThreshold = 2 * g.length() * h
      for (let pass = 0; pass < (hasAngularContacts ? 24 : 6); pass++) {
        const rows = sweep?.()
        if (rows) stats.sweepPasses++
        else stats.directPasses++
        let penetrations = false
        for (let i = 0; i < moving.length; i++) {
          const a = moving[i]
          if (!a.enabled) continue
          const pair = (b: Body, index: number) => {
            if (
              a.instance.owner === b.instance.owner ||
              !b.enabled ||
              mounts?.excluded(a, b) ||
              !canCollide(a.groups, b.groups)
            )
              return
            stats.pairChecks++
            if (a.position.distanceToSquared(b.position) > (a.bound + b.bound + 2e-8) ** 2) return
            stats.narrowPhaseTests++
            const key = i * bodies.length + index
            // Later position passes need updated separation, but the solver
            // has already captured this pair's contact points.
            const first = !resolved.has(key)
            const c = contact(a, b, first, supportGap)
            if (!c) return
            if (!contacts.has(key))
              contacts.set(key, [a.instance.name, b.instance.name].sort() as [string, string])
            if (c.overlap > 1e-7) penetrations = true
            const threshold = externalLoads
              ? 2 * h * Math.max(a.acceleration.length(), b.acceleration.length())
              : gravityThreshold
            const { n, overlap } = c
            const approach = b.travel.dot(n) - a.travel.dot(n)
            const elasticity = pairRestitution(a.instance.config, b.instance.config)
            const mu = (a.instance.config.friction + b.instance.config.friction) / 2
            if (first) {
              const receipts = audit?.record(carrier(a), carrier(b), c, mu, elasticity, threshold, a, b)
              // A line contact with a stationary plane can roll continuously.
              // Exclude impacts, rim contacts and bodies in another collision.
              if (b.cylinder && b.invMass) rolling.set(b, null)
              if (a.cylinder && !a.instance.assembly) {
                const steady =
                  !a.spinAxis &&
                  !mounts?.attached(a) &&
                  !rolling.has(a) &&
                  !b.instance.contactMesh &&
                  b.instance.config.shape === 'box' &&
                  !b.invMass &&
                  !b.instance.drive &&
                  c.points.length === 2 &&
                  Math.abs(overlap + a.travel.dot(n)) < 1e-7 &&
                  Math.abs(a.velocity.dot(n)) <= threshold
                rolling.set(
                  a,
                  steady ? { normal: n, velocity: a.velocity.clone(), spin: a.spin.clone() } : null,
                )
              }
              if (c.points.length >= 3) {
                if (b.invMass && !elasticity) resting.set(key, [a, b])
                if (a.invMass && !a.radius) supported.add(carrier(a))
                if (b.invMass && !b.radius) supported.add(carrier(b))
              }
              for (const point of c.points) {
                const row = constraint(
                  carrier(a),
                  carrier(b),
                  point,
                  n,
                  mu,
                  elasticity,
                  threshold,
                  receipts,
                )
                // Estimate the starting gap along the current normal. A newly
                // closed gap or incoming impact must keep its impulse timing.
                if (mounts?.sustained && overlap - approach >= -1e-7 && !row.target) {
                  const kick = h * (a.acceleration.dot(n) - b.acceleration.dot(n))
                  row.sustained = Math.abs(row.normal.speed() - kick) <= 1e-8
                }
                if (row.sustained && pass === 0 && point === c.points[0]) {
                  const first = carrier(a),
                    second = carrier(b)
                  gaps.push({
                    a: first,
                    b: second,
                    n,
                    plane: overlap + (first.position.dot(n) - second.position.dot(n)),
                  })
                }
                constraints.push(row)
              }
              resolved.add(key)
            }
            const depth = Math.max(0, overlap)
            const bounce =
              first && approach >= depth - 1e-9 && approach > threshold * h
                ? atSpeed(elasticity, approach / h)
                : 0
            const correction = (depth * (1 + bounce)) / (a.invMass + b.invMass)
            translate(a, n, correction * a.invMass)
            translate(b, n, -correction * b.invMass)
          }
          if (rows) {
            for (const j of rows[i]) {
              if (j < fixed.length) pair(fixed[j], moving.length + j)
              else pair(moving[j - fixed.length], j - fixed.length)
            }
          } else {
            for (let j = 0; j < fixed.length; j++) pair(fixed[j], moving.length + j)
            for (let j = i + 1; j < moving.length; j++) pair(moving[j], j)
          }
        }
        if (!penetrations) break
        if (mounts) {
          if (pass === 0 && gaps.length > 1) closeGaps(gaps, mounts.drivingBodies())
          mounts.project()
          sync()
        }
      }
      if (mounts) {
        const linked: ContactRow[][] = [],
          independent: ContactRow[] = []
        for (const group of normalGroups(constraints)) {
          const coupled = group.some(
            ({ normal }) => mounts.isLinked(normal.a) || mounts.isLinked(normal.b),
          )
          if (coupled) linked.push(group)
          else for (const row of group) independent.push(row)
        }
        solveContacts(independent, supported)
        mounts.velocity(h, linked, integrationStep - 1, subdivision, end, divisions, onJointResidual)
      } else solveContacts(constraints, supported)
      audit?.finish()
      // The ballistic prediction includes gravity over h but no friction.
      // Integrate the isolated contact's tangential impulse at mid-step.
      for (const [body, start] of rolling) {
        if (!start) continue
        const dv = body.velocity.clone().sub(start.velocity).projectOnPlane(start.normal)
        body.position.addScaledVector(dv, h / 2)
        const axis = new Vector3(0, 0, 1).applyQuaternion(body.orientation)
        const angle = (body.spin.clone().sub(start.spin).dot(axis) * h) / 2
        body.orientation.premultiply(new Quaternion().setFromAxisAngle(axis, angle)).normalize()
        body.inverse.copy(body.orientation).invert()
      }
      for (const b of supported) {
        // Remove roundoff at rest, measured as maximum surface speed in mm/s.
        if (b.velocity.length() + b.spin.length() * b.instance.half.length() < 1e-8) {
          b.velocity.setScalar(0)
          b.spin.setScalar(0)
        }
      }
    }
    return {
      supportsImpact: !sheets.size && !mounts,
      setMotorTarget: mounts?.setTarget,
      observeMotors: mounts?.observe,
      selfContacts,
      clothPositions: (name) => sheets.get(name)!.positions(),
      setClothGroups(name, groups) {
        sheets.get(name)!.setGroups(groups)
      },
      motion(i) {
        const b = carrier(bodies[i])
        return {
          position: b.position.clone(),
          orientation: b.orientation.clone(),
          velocity: b.velocity.clone(),
          spin: b.spin.clone(),
        }
      },
      impulse(i, delta, point, moment) {
        const b = carrier(bodies[i])
        pushed.add(b)
        const push = new Vector3(...delta)
        b.velocity.addScaledVector(push, b.invMass)
        if (moment) b.spin.add(torque(b, moment))
        if (point) b.spin.add(torque(b, point.clone().sub(b.position).cross(push)))
      },
      reset(i) {
        const b = carrier(bodies[i])
        pushed.delete(b)
        for (const [key, pair] of resting) if (pair.some((p) => carrier(p) === b)) resting.delete(key)
        Object.assign(b, makeBody(b.instance, !!b.instance.assembly), {
          enabled: b.enabled,
          groups: b.groups,
        })
        sync()
      },
      setGroups(i, groups) {
        bodies[i].groups = groups
      },
      enable(i, enabled) {
        bodies[i].enabled = enabled
        carrier(bodies[i]).enabled = enabled
      },
      step(seconds, external, probe, interior) {
        mounts?.captureStart(integrationStep)
        integrationStep++
        contacts.clear()
        clothContacts.clear()
        selfContacts.clear()
        if (pushed.size) resolvePush()
        pushed.clear()
        for (const b of mobile) {
          b.acceleration.copy(g)
          b.moment = undefined
        }
        if (external)
          for (const [i, load] of external) {
            const b = carrier(bodies[i])
            b.acceleration.addScaledVector(load.force, b.invMass)
            if (load.moment.lengthSq()) b.moment = load.moment
          }
        const paths = driven.map((b) => {
          const target = b.instance.drive!(seconds)
          const start = b.orientation.clone()
          const angle = shortArcSpin(start, target.rotation, dt, b.spin)
          const distance = b.position.distanceTo(
            target.position.clone().add(b.instance.center.clone().applyQuaternion(target.rotation)),
          )
          const sweep = distance + angle * (b.instance.half.length() + b.instance.center.length())
          const origin = b.position.clone().sub(b.instance.center.clone().applyQuaternion(start))
          return { b, target, start, origin, sweep }
        })
        const obstacleTravel = paths.reduce((d, p) => (p.b.enabled ? Math.max(d, p.sweep) : d), 0)
        let count = 1
        function boundMotion() {
          for (const b of mobile) {
            if (!b.enabled) continue
            const config = b.instance.config
            if (config.type === 'dynamic' && config.ccd) {
              // A fixed world axis has constant axial inertia throughout the sweep.
              const acceleration = !b.moment
                ? 0
                : b.spinAxis
                  ? torque(b, b.moment).length()
                  : b.moment.length() * inverseInertiaBound(b)
              const angular = b.spin.length() + acceleration * dt
              const sweep = b.radius ? 0 : angular * b.bound
              const travel =
                (b.velocity.length() + sweep + b.acceleration.length() * dt) * dt + obstacleTravel
              count = Math.max(count, Math.ceil(travel / (0.35 * b.size)))
            }
          }
        }
        boundMotion()
        if (travelPredictor) {
          // Include a motor starting from rest and retain the original
          // bound when a braking motor predicts a smaller velocity.
          travelPredictor.predictTravel(dt)
          boundMotion()
          travelPredictor.restoreTravel(0)
        }
        if (count > 512)
          throw Error('Native motion requires more than 512 subdivisions. Reduce dt or speed.')
        // CCD and motors share the same interval. Integrate the coupled world
        // together so contacts, travel stops and effort caps see the same h.
        if (motorStepLimit !== undefined && mounts) {
          const { divisions, relaxed } = mounts.motorDivisions(dt, motorStepLimit, count)
          if (relaxed) stats.motorRelaxedIntervals!++
          stats.motorExtraSteps! += divisions - count
          count = divisions
        }
        const base = dt / count
        // Probe copies of the free trajectories before the contact solver applies
        // its impulses and position corrections. Never rewind the live bodies.
        function predict(body: Body, substep: number, fraction: number): Body {
          if (!fraction || !body.enabled || (!body.invMass && !body.instance.drive)) return body
          const copy = {
            ...body,
            acceleration: body.acceleration.clone(),
            position: body.position.clone(),
            orientation: body.orientation.clone(),
            inverse: body.inverse.clone(),
            velocity: body.velocity.clone(),
            spin: body.spin.clone(),
            travel: new Vector3(),
          }
          if (body.instance.assembly && pieces.has(body) === false)
            place(copy, predict(carrier(body), substep, fraction))
          else if (copy.invMass) advance(copy, base * fraction)
          else {
            const path = paths.find((p) => p.b === body)!
            drive(copy, path.start, path.origin, path.target, (substep + fraction) / count, dt)
          }
          return copy
        }
        let subdivision = 0
        for (let i = 1; i <= count; i++) {
          let elapsed = i - 1
          while (elapsed < i) {
            const preview = crossings || probe ? travelPredictor : undefined
            preview?.predictTravel(base * (i - elapsed))
            sync()
            const split = crossings?.(
              base * (i - elapsed),
              (b, u) => predict(b, elapsed, u * (i - elapsed)),
              !!onContact,
            )
            const fraction = split?.fraction ?? 1
            const end = fraction === 1 ? i : elapsed + (i - elapsed) * fraction
            if (end <= elapsed || ++subdivision > 512)
              throw Error('Native motion requires more than 512 subdivisions. Reduce dt or speed.')
            if (end < i && split) stats[split.counter]++
            const h = base * (end - elapsed)
            if (probe && !probe.hit)
              for (const [ia, ib] of probe.pairs) {
                const a = bodies[ia],
                  b = bodies[ib]
                if (
                  a.enabled &&
                  b.enabled &&
                  (a.invMass || b.invMass) &&
                  !mounts?.excluded(a, b) &&
                  canCollide(a.groups, b.groups)
                ) {
                  const pose = (body: Body, u: number) => predict(body, elapsed, u * (end - elapsed))
                  const hit = locateContact((u) => contact(pose(a, u), pose(b, u)))
                  if (hit) {
                    const { u, manifold } = hit
                    const fraction = (elapsed + u * (end - elapsed)) / count
                    if (probe.hit && probe.hit.fraction <= fraction) continue
                    probe.hit = {
                      fraction,
                      normal: manifold.n.toArray(),
                      points: manifold.points.map((p) => p.toArray()),
                      overlapMm: Math.max(0, manifold.overlap),
                      transforms: Object.fromEntries(
                        bodies.map((body) => [body.instance.name, transform(pose(body, u))]),
                      ),
                    }
                  }
                }
              }
            preview?.restoreTravel(0)
            mounts?.prepare(h)
            for (const { b, target, start, origin } of paths)
              drive(b, start, origin, target, end / count, dt)
            if (audit) beginAudit(audit, subdivision, end / count, split?.witness)
            integrate(h, !!external?.size, subdivision, end, count)
            stepCloth(h, g, dt, end === count)
            if (end < count) interior?.(end / count)
            elapsed = end
          }
        }
      },
      firstViolation: audit?.firstViolation,
      diagnostics: () => ({ ...stats, ...(audit && { impacts: audit.snapshot() }) }),
      contacts: () =>
        [...contacts.values(), ...clothContacts.values()]
          .sort()
          .map(([a, b]): [string, string] => [a, b]),
      transforms: () => Object.fromEntries(bodies.map((b) => [b.instance.name, transform(b)])),
      free() {
        contacts.clear()
      },
    }
  },
}
