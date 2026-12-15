import type { projectionCounters } from './joint-residual.js'
import { contactGroups } from './contact-groups.js'
import { refineFriction } from './friction-block.js'
import { prepareNormalRefinement, refineNormals, type ElasticRow } from './normal-block.js'
import { jointKernel } from './rigid-runtime.js'
import { indexContacts, packContacts, readContacts, type BodyIds } from './relax.js'
import { velocityDrive } from './velocity-drive.js'
import { Quaternion, Vector3 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
import type { Body } from './native.js'
import { motion, placement, jointAudit, type JointObserver, type Reaction } from './joint-audit.js'
import type { Assembly } from './assembly-certificate.js'
import { torque, spinMomentum, type constraint, impulseRow, angularRow } from './impulse.js'
import { hingeAngle, jointRotationError } from './joints.js'

type Observer = Parameters<NonNullable<Solver['observeMotors']>>[0]
type Mount = NonNullable<PhysicsInput['joints']>[number]
type Contact = ReturnType<typeof constraint>
type ContactRow = Contact['normal']
type JointBlock = ReturnType<typeof block>
type RefinementStats = {
  normalBlocks: number
  peakFactorEntries: number
  frictionBlocks: number
  peakFrictionEntries: number
  frictionBudgetHits: number
}
type ProjectionStats = RefinementStats & typeof projectionCounters

type ContactIndex = Map<ContactRow['a'], ContactRow[]>

function restingRows(contacts: ReturnType<typeof constraint>[]) {
  const rows: ContactIndex = new Map()
  for (const c of contacts) {
    if (!c.sustained) continue
    for (const endpoint of [c.normal.a, c.normal.b]) {
      if (!endpoint.invMass) continue
      let group = rows.get(endpoint)
      if (!group) rows.set(endpoint, (group = []))
      group.push(c.normal)
      if (c.friction) group.push(c.u, c.v)
    }
  }
  return rows
}

type Change = { linear: Vector3; first: Vector3; second: Vector3 }
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

function correct(body: Body, linear: Vector3, angular: Vector3, scale: number) {
  if (!body.invMass) return
  body.position.addScaledVector(linear, scale)
  const angle = angular.length()
  if (!angle) return
  body.orientation
    .premultiply(new Quaternion().setFromAxisAngle(angular.divideScalar(angle), Math.min(angle, 0.5)))
    .normalize()
  body.inverse.copy(body.orientation).invert()
}

// Build the inverse-mass response of each constraint, projecting out all
// preceding rows. The free axis comes last so its motor cannot move a locked
// axis. The last diagonal includes the inertia of the entire offset mount.
function block(j: Mount, a: Body, b: Body, observe?: Observer, audited = false) {
  const { config, frameA, frameB, offsetA, offsetB } = j
  const qa = a.orientation.clone().multiply(frameA)
  const qb = b.orientation.clone().multiply(frameB)
  const relative = qa.clone().invert().multiply(qb)
  const ra = offsetA.clone().applyQuaternion(a.orientation)
  const rb = offsetB.clone().applyQuaternion(b.orientation)
  const delta = b.position.clone().add(rb).sub(a.position).sub(ra)
  const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((v) =>
    v.applyQuaternion(qa),
  )
  const armA = config.type === 'slider' ? ra.clone().add(delta) : ra
  const reaction = audited ? { linear: new Vector3(), couple: new Vector3() } : undefined
  const locked: ReturnType<typeof row>[] = []
  function row(axis: Vector3, angular: boolean, error: number) {
    const linear = angular ? new Vector3() : axis
    // Slider directions rotate with A, so the derivative uses B's mount
    // relative to A's center even after travel along the free axis.
    const first = angular ? axis.clone().negate() : axis.clone().cross(armA)
    const second = angular ? axis : rb.clone().cross(axis)
    const dot = (x: Change): number =>
      linear.dot(x.linear) * (a.invMass + b.invMass) + first.dot(x.first) + second.dot(x.second)
    const response: Change = {
      linear: linear.clone(),
      first: torque(a, first),
      second: torque(b, second),
    }
    // Keep unscaled angular impulses separate from the inverse-inertia
    // response so the verifier can reconstruct the latter independently.
    const couple = audited ? (angular ? axis.clone() : new Vector3()) : undefined
    // A long arm can cancel nearly the entire free response. Project
    // again after a tenfold loss in mass-weighted norm to recover the
    // small residual without relaxing the constraint or its audit.
    const free = dot(response)
    let diagonal = free
    for (let pass = 0; pass < 2; pass++) {
      for (const prior of locked) {
        const scale = -prior.dot(response) / prior.diagonal
        add(response, prior.response, scale)
        if (couple) couple.addScaledVector(prior.couple!, scale)
      }
      diagonal = dot(response)
      if (diagonal >= free * 0.01) break
    }
    if (!(diagonal > 0)) throw Error('Singular joint ' + j.name)
    function speed() {
      return linear.dot(b.velocity) - linear.dot(a.velocity) + first.dot(a.spin) + second.dot(b.spin)
    }
    function push(impulse: number) {
      if (reaction) {
        reaction.linear.addScaledVector(response.linear, impulse)
        reaction.couple.addScaledVector(couple!, impulse)
      }
      a.velocity.addScaledVector(response.linear, -impulse * a.invMass)
      b.velocity.addScaledVector(response.linear, impulse * b.invMass)
      a.spin.addScaledVector(response.first, impulse)
      b.spin.addScaledVector(response.second, impulse)
    }
    // Use the original mount Jacobian for a simultaneous correction.
    // ImpulseRow pushes its first body positively, hence the reversed order.
    function equation(
      left: Body,
      right: Body,
      target: number,
      sign = 0,
      prior = 0,
      maxImpulse?: number,
    ) {
      const direction = sign < 0 ? axis.clone().negate() : axis
      const normal = angular
        ? angularRow(right, left, direction)
        : impulseRow(right, left, rb, armA, direction)
      normal.seedApplied(prior)
      return {
        normal,
        target,
        compliance: 0,
        maxImpulse,
        bilateral: sign === 0,
        record() {
          const change = normal.total() - prior
          if (reaction) (angular ? reaction.couple : reaction.linear).addScaledVector(direction, change)
          if (maxImpulse !== undefined) applied = normal.total() * diagonal
          if (sign) stopped += sign * change * diagonal
        },
      }
    }
    function pack(packet: Float64Array, at: number) {
      linear.toArray(packet, at)
      first.toArray(packet, at + 3)
      second.toArray(packet, at + 6)
      response.linear.toArray(packet, at + 9)
      response.first.toArray(packet, at + 12)
      response.second.toArray(packet, at + 15)
      packet[at + 18] = diagonal
      if (couple) couple.toArray(packet, at + 19)
      else packet.fill(0, at + 19, at + 22)
    }
    return { response, diagonal, dot, speed, push, error, couple, angular, equation, pack }
  }
  for (let i = config.type === 'slider' ? 1 : 0; i < 3; i++)
    locked.push(row(axes[i], false, delta.dot(axes[i])))
  if (config.type !== 'ball') {
    const rotation = new Vector3(relative.x, relative.y, relative.z)
    if (config.type === 'hinge') {
      const swing = new Quaternion().setFromUnitVectors(
        new Vector3(1, 0, 0),
        new Vector3(1, 0, 0).applyQuaternion(relative),
      )
      rotation.set(swing.x, swing.y, swing.z).multiplyScalar(2)
    } else rotation.multiplyScalar(relative.w < 0 ? -2 : 2)
    if ((a.invMass && !a.spinAxis) || (b.invMass && !b.spinAxis)) {
      for (let i = config.type === 'hinge' ? 1 : 0; i < 3; i++)
        locked.push(row(axes[i], true, rotation.getComponent(i)))
    } else {
      // Both endpoints have at most one spin direction. Build the angular
      // rows in their union so a world lock never adds a duplicate row.
      const directions: Vector3[] = []
      for (const { spinAxis } of [a, b])
        if (spinAxis?.lengthSq() && !directions.some((d) => d.equals(spinAxis)))
          directions.push(spinAxis)
      const unsupported = (v: Vector3) =>
        directions.reduce((r, d) => r.addScaledVector(d, -d.dot(v)), v.clone())
      rotation.applyQuaternion(qa)
      if (
        unsupported(b.spin.clone().sub(a.spin)).length() > 1e-9 ||
        unsupported(rotation).length() > 1e-8
      )
        throw Error('Joint motion conflicts with rotationAxis: ' + j.name)
      if (config.type === 'hinge') {
        if (unsupported(axes[0]).length() > 1e-10)
          throw Error('Hinge axis blocked by rotationAxis: ' + j.name)
        if (directions.length === 2) {
          const normal = directions[0].clone().cross(directions[1]).cross(axes[0]).normalize()
          locked.push(row(normal, true, normal.dot(rotation)))
        }
      } else for (const axis of directions) locked.push(row(axis, true, axis.dot(rotation)))
    }
  }
  const value = config.type === 'slider' ? delta.dot(axes[0]) : hingeAngle(relative)
  const axial = 'axis' in config ? row(axes[0], config.type === 'hinge', 0) : undefined
  const limits = 'axis' in config ? config.limits : undefined
  const motor = 'axis' in config ? config.motor : undefined
  const mode = motor && 'velocity' in motor && motor.predictTravel
  const integrated = mode === 'exponential' || mode === 'sustained'
  // Project applied forces and moments through the locked rows. The
  // angular responses already include world inverse inertia. Loads are
  // live even when a cached joint block still matches the current pose.
  function axialAcceleration({ linear, first, second }: Change) {
    return (
      (b.invMass ? linear.dot(b.acceleration) : 0) -
      (a.invMass ? linear.dot(a.acceleration) : 0) +
      (a.moment ? first.dot(a.moment) : 0) +
      (b.moment ? second.dot(b.moment) : 0)
    )
  }
  function lower(h: number) {
    return Math.min(0, (limits![0] - value) / h)
  }
  function upper(h: number) {
    return Math.max(0, (limits![1] - value) / h)
  }
  function excess(h: number) {
    if (!limits || !axial) return 0
    const speed = axial.speed()
    return speed - clamp(speed, lower(h), upper(h))
  }
  // The scalar drive uses speed change. A coupled row uses physical
  // impulse, so its compliance includes the projected inverse mass.
  let driveGain = 0,
    driveTarget = 0,
    driveCap = 0
  let restingKick: ContactTerms | undefined
  let driveLoad = 0,
    driveSpeed = 0
  function proposal(h: number, free: number, load = driveLoad) {
    return velocityDrive(
      h,
      driveSpeed - free + h * load,
      driveGain,
      load,
      motor!.maxEffort * axial!.diagonal,
    )
  }
  // With a time interval these are velocity rows. Without one, solve
  // displacements on proxy bodies, including any existing penetration.
  function equations(left: Body, right: Body, h?: number, estimate?: { free: number; load: number }) {
    const rows = locked.map((r) => r.equation(left, right, h ? 0 : -r.error))
    if (h && axial && driveCap) {
      let target = driveTarget / driveGain
      let compliance = axial.diagonal / (h * driveGain)
      if (integrated) {
        // The derivative of final speed with respect to incoming speed is
        // exp(-damping * uncapped time). Constant-effort phases have unit
        // derivative. Keep a finite tangent even for an entirely capped step.
        const free = estimate?.free ?? axial.speed() - applied - stopped
        const p = proposal(h, free, estimate?.load)
        const response = clamp(-Math.expm1(-driveGain * (h - p.leading - p.trailing)), 1e-8, 1 - 1e-10)
        target = free + p.impulse / response
        compliance = (axial.diagonal * (1 - response)) / response
      }
      const r = axial.equation(left, right, target, 0, applied / axial.diagonal, driveCap)
      r.compliance = compliance
      rows.push(r)
    }
    if (axial && limits && !(h && mode && !driveCap)) {
      const load = h ? stopped / axial.diagonal : 0
      rows.push(
        axial.equation(left, right, h ? lower(h) : limits[0] - value, 1, Math.max(0, load)),
        axial.equation(left, right, h ? -upper(h) : value - limits[1], -1, Math.max(0, -load)),
      )
    }
    return rows
  }
  let projectedSpeed: number | undefined
  const speedBefore = observe && motor && axial ? axial.speed() : 0
  let applied = 0,
    stopped = 0
  return {
    locked,
    a,
    b,
    get nonlinear() {
      return integrated && driveCap > 0
    },
    // Evaluate the original capped law at the corrected free speed. The
    // velocity solve determines the net impulse. At an engaged stop the
    // implicit drive law splits that impulse between motor and stop.
    checkDrive(h: number, rows: ReturnType<typeof equations>) {
      const drive = rows[locked.length]
      const stop = limits
        ? rows[locked.length + 1].normal.total() - rows[locked.length + 2].normal.total()
        : 0
      const total = (drive.normal.total() + stop) * axial!.diagonal
      const speed = axial!.speed()
      const free = speed - total
      const load = restingKick
        ? axialAcceleration(axial!.response) + contactKick(restingKick) / h
        : driveLoad
      const p = proposal(h, free, load)
      const trial = free + p.impulse
      const safe = limits ? clamp(trial, lower(h), upper(h)) : trial
      const cap = driveCap * axial!.diagonal
      const motorImpulse =
        trial === safe ? total : clamp(h * (driveTarget - driveGain * safe), -cap, cap)
      const limitImpulse = total - motorImpulse
      const accepted =
        Math.abs(safe - speed) < 5e-11 &&
        Math.abs(motorImpulse) <= cap + 1e-9 &&
        (trial === safe || (safe - trial) * limitImpulse >= 0)
      return {
        free,
        load,
        accepted,
        commit() {
          driveLoad = load
          applied = motorImpulse
          stopped = limitImpulse
        },
      }
    },
    equations,
    excess,
    get rotationError() {
      return jointRotationError(relative, config.type)
    },
    poseError: limits ? Math.abs(value - clamp(value, ...limits)) : 0,
    unresolved(h: number) {
      if (locked.some((row) => Math.abs(row.speed()) > 1e-9)) return true
      if (axial && driveCap) {
        if (integrated) {
          const free = axial.speed() - applied - stopped
          const trial = free + proposal(h, free).impulse
          const safe = limits ? clamp(trial, lower(h), upper(h)) : trial
          if (Math.abs(safe - axial.speed()) > 5e-11) return true
        } else {
          const cap = driveCap * axial.diagonal
          if (Math.abs(applied - clamp(h * (driveTarget - driveGain * axial.speed()), -cap, cap)) > 1e-9)
            return true
        }
      }
      if (!limits || !axial) return false
      const error = stopped === 0 ? excess(h) : axial.speed() - (stopped > 0 ? lower(h) : upper(h))
      return Math.abs(error) > 1e-9
    },
    resetImpulses() {
      applied = stopped = driveCap = 0
    },
    predictTravel(h: number, target: number) {
      if (!axial || !motor || !('velocity' in motor)) return
      const speed = axial.speed()
      const gain = h * motor.damping
      const acceleration = axialAcceleration(axial.response)
      const load = h * acceleration
      const cap = motor.maxEffort * h * axial.diagonal
      const drive = (gain * (target - speed - load)) / (1 + gain)
      // advance() already drifts with half the load kick. Complete the
      // implicit endpoint estimate, or use the mean kick at saturation.
      let change = integrated
        ? velocityDrive(h, target - speed, motor.damping, acceleration, motor.maxEffort * axial.diagonal)
            .drift
        : Math.abs(drive) >= cap
          ? (Math.sign(drive) * cap) / 2
          : clamp(drive + load / 2, -cap / 2, cap / 2)
      if (limits) {
        const drift = speed + load / 2
        change = clamp(
          change,
          Math.min(0, (limits[0] - value) / h - drift),
          Math.max(0, (limits[1] - value) / h - drift),
        )
      }
      axial.push(change / axial.diagonal)
    },
    settled(target: number, dt: number, tolerance: number) {
      if (!axial || !motor) return false
      const speed = axial.speed()
      if ('position' in motor) {
        // Convert remaining displacement to a speed on the spring time scale.
        // A turning point can have zero speed while far from equilibrium.
        if (Math.hypot(speed, Math.sqrt(motor.stiffness) * (target - value)) > tolerance) return false
      } else {
        const acceleration = motor.predictTravel ? axialAcceleration(axial.response) : 0
        // An unsaturated velocity motor balances the load at v = target + a/d.
        // Require enough effort to cover the entire speed tolerance band.
        if (
          acceleration &&
          Math.abs(acceleration) + motor.damping * tolerance >= motor.maxEffort * axial.diagonal
        )
          return false
        if (Math.abs(speed - (target + acceleration / motor.damping)) > tolerance) return false
      }
      const travel = (Math.abs(speed) + tolerance) * dt
      if (config.type === 'hinge' && travel > 0.75) return false
      return !limits || (value - travel > limits[0] && value + travel < limits[1])
    },
    reaction(h: number, target?: number): Reaction {
      // A neighboring constraint can still change the endpoint speed
      // after the last scalar pass. Certify the free drive at that final
      // speed, leaving the actual applied and stopped impulses unchanged.
      const exponential =
        integrated && axial && driveCap
          ? { load: driveLoad, ...proposal(h, axial.speed() - applied - stopped) }
          : undefined
      return {
        name: j.name,
        type: config.type,
        a: config.a,
        b: config.b,
        dynamicA: !!a.invMass,
        dynamicB: !!b.invMass,
        setup: {
          anchor: [...config.anchorA],
          axis: 'axis' in config ? [...config.axis] : [1, 0, 0],
          placements: [placement(a), placement(b)],
        },
        mounts: [
          {
            center: a.position.toArray(),
            orientation: a.orientation.toArray(),
            offset: offsetA.toArray(),
            frame: frameA.toArray(),
          },
          {
            center: b.position.toArray(),
            orientation: b.orientation.toArray(),
            offset: offsetB.toArray(),
            frame: frameB.toArray(),
          },
        ],
        armA: (config.type === 'slider' ? ra.clone().add(delta) : ra).toArray(),
        armB: rb.toArray(),
        axis: axes[0].toArray(),
        linear: reaction!.linear.toArray(),
        couple: reaction!.couple.toArray(),
        drive: axial ? applied / axial.diagonal : 0,
        limit: axial ? stopped / axial.diagonal : 0,
        maxEffort: motor?.maxEffort ?? 0,
        limited: !!limits,
        ...(axial
          ? {
              control: {
                coordinate: value,
                ...(exponential && { exponential }),
                inverseMass: axial.diagonal,
                target: target ?? 0,
                damping: motor?.damping ?? 0,
                stiffness: motor && 'stiffness' in motor ? motor.stiffness : 0,
                ...(limits ? { limits: [...limits] as [number, number] } : {}),
                ...(!a.invMass ? { supportA: motion(a) } : {}),
                ...(!b.invMass ? { supportB: motion(b) } : {}),
              },
            }
          : {}),
      }
    },
    axialSpeed: axial?.speed,
    report(seconds: number, intervalStart?: number) {
      if (observe && motor && axial && 'axis' in config)
        observe({
          name: j.name,
          type: config.type,
          seconds,
          impulse: applied / axial.diagonal,
          speedBefore: intervalStart ?? projectedSpeed ?? speedBefore,
          ...((intervalStart !== undefined || projectedSpeed !== undefined) && {
            speedBeforeSolve: speedBefore,
          }),
          speedAfter: axial.speed(),
        })
    },
    project(start?: typeof locked, h = 0, projection?: { repeat: boolean }) {
      const change = { linear: new Vector3(), first: new Vector3(), second: new Vector3() }
      let error = 0
      function solve(r: ReturnType<typeof row>, e: number) {
        error = Math.max(error, Math.abs(e))
        const impulse = -(e + r.dot(change)) / r.diagonal
        add(change, r.response, impulse)
        return impulse
      }
      // The initial constraint directions supply the curvature impulse
      // during free drift. Without a starting basis only repair position.
      for (const [i, r] of locked.entries()) {
        const basis = start?.[i] ?? r
        const impulse = solve(basis, r.error)
        if (start) basis.push(impulse / h)
      }
      if (axial && limits) {
        const predicted = value + axial.dot(change)
        if (predicted < limits[0] || predicted > limits[1]) {
          solve(axial, value - clamp(predicted, ...limits))
          // A stop repair must not propagate into later curvature impulses.
          if (projection) projection.repeat = false
        }
      }
      correct(a, change.linear, change.first, -a.invMass)
      correct(b, change.linear, change.second, b.invMass)
      return error
    },
    contactLoad(contacts?: ContactIndex) {
      if (!axial || mode !== 'sustained' || !contacts) return
      const { linear, first, second } = axial.response
      const terms: { row: ContactRow; weight: number }[] = []
      function collect(body: Body, angular: Vector3, sign: number) {
        for (const row of contacts?.get(body) ?? []) {
          const weight = row.project(body, linear, angular, sign)
          if (weight) terms.push({ row, weight })
        }
      }
      collect(a, first, -1)
      collect(b, second, 1)
      if (terms.length) return terms
    },
    velocityBlock(h: number, target?: number, terms?: ContactTerms) {
      // Predicted drives enforce stops during drift and the final solve.
      const axis =
        axial && (limits || target !== undefined) && !(target === undefined && mode) ? axial : undefined
      const k = motor && 'position' in motor ? motor.stiffness : 0
      const gain = motor ? motor.damping + h * k : 0
      const drive =
        motor && target !== undefined
          ? 'velocity' in motor
            ? motor.damping * target
            : k * (target - value)
          : 0
      const coupled = !!(axis && motor && integrated && target !== undefined)
      driveCap = axis && motor && target !== undefined ? motor.maxEffort * h : 0
      driveGain = gain
      driveTarget = drive
      driveSpeed = target ?? 0
      restingKick = coupled ? terms : undefined
      const load = restingKick ?? []
      return {
        a,
        b,
        needsSlots: load.length > 0,
        size: 15 + 22 * (locked.length + Number(!!axis)) + 2 * load.length,
        pack(p: Float64Array, at: number, ids: BodyIds, slots: Map<ContactRow, number>) {
          p.set(
            [
              ids.get(a)!,
              ids.get(b)!,
              a.invMass,
              b.invMass,
              locked.length,
              axis ? (coupled ? 2 : 1) : 0,
              limits ? lower(h) : -Number.MAX_VALUE,
              limits ? upper(h) : Number.MAX_VALUE,
              gain,
              drive,
              axis ? driveCap * axis.diagonal : 0,
              driveSpeed,
              coupled ? axialAcceleration(axis!.response) : 0,
              coupled ? motor!.maxEffort * axis!.diagonal : 0,
              load.length,
            ],
            at,
          )
          at += 15
          for (const r of locked) {
            r.pack(p, at)
            at += 22
          }
          if (axis) {
            axis.pack(p, at)
            at += 22
          }
          for (const { row, weight } of load) {
            p[at++] = slots.get(row)!
            p[at++] = weight
          }
        },
        write(p: Float64Array, at: number) {
          p[at] = applied
          p[at + 1] = stopped
          p[at + 2] = driveLoad
          p[at + 9] = Number(!!observe && !!axis && !!motor && !mode && target !== undefined)
          p[at + 10] = speedBefore
          if (reaction) {
            reaction.linear.toArray(p, at + 3)
            reaction.couple.toArray(p, at + 6)
          } else p.fill(0, at + 3, at + 9)
        },
        read(p: Float64Array, at: number) {
          applied = p[at]
          stopped = p[at + 1]
          driveLoad = p[at + 2]
          if (p[at + 9] && p[at + 10] !== speedBefore) projectedSpeed = p[at + 10]
          if (reaction) {
            reaction.linear.fromArray(p, at + 3)
            reaction.couple.fromArray(p, at + 6)
          }
        },
      }
    },
  }
}

type ContactTerms = { row: ContactRow; weight: number }[]
function contactKick(terms: ContactTerms) {
  let kick = 0
  for (const { row, weight } of terms) kick += weight * row.total()
  return kick
}
type VelocityBlock = ReturnType<JointBlock['velocityBlock']>

// Batch a complete interval. Only the coupled block corrections interrupt
// the Rust iteration loop. Write their corrected velocities back on resume.
function jointIterations() {
  let scratch = new Float64Array(0)
  let run: ReturnType<typeof jointKernel> | undefined
  const slots = new Map<ContactRow, number>()
  return (
    h: number,
    blocks: VelocityBlock[],
    contacts: Contact[],
    refinements: (() => boolean)[],
    stats: RefinementStats & { velocityPasses: number; velocityLimitHits: number },
    correct: () => void,
  ) => {
    if (!blocks.length && !contacts.length) return
    run ??= jointKernel()
    const ids: BodyIds = new Map()
    indexContacts(contacts, ids)
    if (contacts.length && blocks.some((block) => block.needsSlots)) {
      for (let i = 0; i < contacts.length; i++) {
        const c = contacts[i]
        slots.set(c.normal, i * 4)
        slots.set(c.u, i * 4 + 1)
        slots.set(c.v, i * 4 + 2)
      }
    }
    const geometry = 9 + 66 * contacts.length
    let loads = geometry
    for (const block of blocks) {
      if (!ids.has(block.a)) ids.set(block.a, ids.size + 1)
      if (!ids.has(block.b)) ids.set(block.b, ids.size + 1)
      loads += block.size
    }
    const jointState = loads + 4 * contacts.length + 6 * ids.size
    const size = jointState + 11 * blocks.length
    if (scratch.length < size) scratch = new Float64Array(Math.max(size, scratch.length * 2))
    const packet = scratch.length === size ? scratch : scratch.subarray(0, size)
    const first = contacts.length || blocks.length > 1 ? 16 : 1
    packet.set([
      contacts.length,
      ids.size,
      blocks.length,
      h,
      0,
      first,
      Number(!!refinements.length),
      loads,
      0,
    ])
    let offset = geometry
    for (const block of blocks) {
      block.pack(packet, offset, ids, slots)
      offset += block.size
    }
    if (slots.size) slots.clear()
    for (;;) {
      packContacts(contacts, ids, packet, 9, loads)
      for (let i = 0; i < blocks.length; i++) blocks[i].write(packet, jointState + 11 * i)
      const result = run(packet)
      if (result < 0) throw Error('Invalid rigid joint iteration packet')
      readContacts(contacts, ids, packet, loads)
      for (let i = 0; i < blocks.length; i++) blocks[i].read(packet, jointState + 11 * i)
      if (result >= 256) {
        for (const refine of refinements) if (refine()) stats.normalBlocks++
        packet[4] = result - 256
        packet[8] = 1
        continue
      }
      if (packet[5] === 16) correct()
      if (!contacts.length) return
      if (result || packet[5] === 128) {
        stats.velocityPasses += result || 128
        if (!result) stats.velocityLimitHits++
        return
      }
      packet[4] = 16
      packet[5] = 128
      packet[8] = 0
    }
  }
}

function jointGroups(constraints: ReturnType<typeof block>[]) {
  return contactGroups(constraints, (c) => [c.a, c.b].filter((body) => body.invMass))
}

// Solve J dq = -error on temporary bodies. Only a curvature solve has
// a starting inertia and a corresponding physical velocity correction.
function solveDisplacements(
  stats: ProjectionStats,
  build: (proxy: (body: Body) => Body) => ElasticRow[],
  drift?: { initial: Map<Body, Quaternion>; h: number },
) {
  const copies = new Map<Body, Body>()
  function proxy(body: Body) {
    let copy = copies.get(body)
    if (!copy) {
      copy = { ...body, velocity: new Vector3(), spin: new Vector3() }
      if (drift) {
        copy.orientation = drift.initial.get(body)!
        copy.inverse = copy.orientation.clone().invert()
      }
      copies.set(body, copy)
    }
    return copy
  }
  if (!solveMixed(build(proxy), [], stats)) {
    stats.jointProjectionFallbacks++
    return
  }
  // Large corrections would be clipped by correct(). Leave these to
  // the bounded sequential passes instead of applying a partial impulse.
  if (drift)
    for (const copy of copies.values())
      if (
        copy.spin.lengthSq() > 0.25 ||
        !Number.isFinite(copy.velocity.lengthSq() + copy.spin.lengthSq())
      ) {
        stats.jointProjectionFallbacks++
        return
      }
  if (drift) stats.jointDriftBlocks++
  else stats.jointPoseBlocks++
  for (const [body, copy] of copies) {
    if (drift && body.invMass) {
      body.velocity.addScaledVector(copy.velocity, 1 / drift.h)
      body.spin.addScaledVector(copy.spin, 1 / drift.h)
    }
    correct(body, copy.velocity, copy.spin, 1)
  }
}

function needsCorrection(c: JointBlock) {
  return c.poseError > 1e-10 || c.locked.some((row) => Math.abs(row.error) > 1e-10)
}

function refinePose(constraints: JointBlock[], stats: ProjectionStats) {
  for (const group of jointGroups(constraints)) {
    if (group.length < 2 || !group.some(needsCorrection)) continue
    solveDisplacements(stats, (proxy) => group.flatMap((c) => c.equations(proxy(c.a), proxy(c.b))))
  }
}

function solveMixed(rows: ElasticRow[], hits: Contact[], stats?: RefinementStats) {
  // A high-degree joint can exhaust the sparse factor budget even when
  // every contact is frictionless. Zero friction projects onto a disk of
  // radius zero, so the same bordered solve handles that case.
  if (!hits.some((c) => c.friction > 0) && refineNormals([...rows, ...hits], stats)) return true
  return refineFriction(hits, stats, rows)
}

// Keep all constraints that share moving bodies in the same system.
// Fixed supports do not couple otherwise independent mechanisms.
function refineLocked(
  h: number,
  constraints: JointBlock[],
  contacts: Contact[] = [],
  stats?: RefinementStats,
) {
  const unresolved = (c: JointBlock) => c.unresolved(h)
  const unresolvedContact = (c: Contact) => {
    const gap = c.normal.speed() - c.target
    if (gap < -1e-9 || (c.normal.total() > 0 && gap > 1e-9)) return true
    if (!c.friction) return false
    // Coulomb friction can leave nonzero slip at the edge of the disk.
    // Compare against the projected impulse rather than raw slip speed.
    const x = c.u.total() - c.step * c.u.speed(),
      y = c.v.total() - c.step * c.v.speed()
    const length = Math.hypot(x, y)
    const scale = length ? Math.min(1, (c.friction * c.normal.total()) / length) : 1
    return Math.hypot(c.u.total() - scale * x, c.v.total() - scale * y) > c.step * 1e-9
  }
  if (
    constraints.length + contacts.length < 2 ||
    (!constraints.some(unresolved) && !contacts.some(unresolvedContact))
  )
    return
  const groups = contactGroups([...constraints, ...contacts], (item) => {
    const { a, b } = 'normal' in item ? item.normal : item
    return [a, b].filter((body) => body.invMass)
  })
  for (const component of groups) {
    if (component.length < 2) continue
    const group: JointBlock[] = [],
      hits: Contact[] = []
    for (const item of component) {
      if ('normal' in item) hits.push(item)
      else group.push(item)
    }
    if (!group.length || (!group.some(unresolved) && !hits.some(unresolvedContact))) continue
    if (group.some((c) => c.nonlinear)) {
      if (!refineDrives(group, h, hits, stats)) continue
    } else {
      const rows = group.flatMap((c) => c.equations(c.a, c.b, h))
      if (!solveMixed(rows, hits, stats)) continue
      for (const row of rows) row.record()
    }
    if (stats && hits.length) {
      if (hits.some((c) => c.friction > 0)) stats.frictionBlocks++
      else stats.normalBlocks++
    }
  }
}
// Each tangent is solved from the same scalar result. A singular or
// unconverged trial must leave both motion and reaction evidence intact.
function refineDrives(group: JointBlock[], h: number, contacts: Contact[], stats?: RefinementStats) {
  const impulses = contacts
    .flatMap((c) => [c.normal, c.u, c.v])
    .map((row) => ({ row, value: row.total() }))
  const bodies = new Set<ContactRow['a']>(group.flatMap((c) => [c.a, c.b]))
  for (const { normal } of contacts) {
    bodies.add(normal.a)
    bodies.add(normal.b)
  }
  const saved = Array.from(bodies, (body) => ({
    body,
    velocity: body.velocity.clone(),
    spin: body.spin.clone(),
  }))
  const estimates: ({ free: number; load: number } | undefined)[] = []
  for (let i = 0; i < 12; i++) {
    const sets = group.map((c, j) => c.equations(c.a, c.b, h, estimates[j]))
    const rows = sets.flat()
    if (!solveMixed(rows, contacts, stats)) return false
    const results = group.map((c, j) => (c.nonlinear ? c.checkDrive(h, sets[j]) : undefined))
    if (results.every((r) => !r || r.accepted)) {
      for (const row of rows) row.record()
      for (const result of results) result?.commit()
      return true
    }
    for (const { body, velocity, spin } of saved) {
      body.velocity.copy(velocity)
      body.spin.copy(spin)
    }
    for (const { row, value } of impulses) row.seedApplied(value)
    results.forEach((r, j) => (estimates[j] = r))
  }
  return false
}

function add(change: Change, response: Change, scale: number) {
  change.linear.addScaledVector(response.linear, scale)
  change.first.addScaledVector(response.first, scale)
  change.second.addScaledVector(response.second, scale)
}

// A projection, final velocity solve and the next preparation can share
// a pose. Rows read live velocities, but their axes, errors and inertia
// depend on both world poses. Keep at most one ordinary block per mount.
function reusableBlock(j: Mount, a: Body, b: Body) {
  const first = snapshot(a),
    second = snapshot(b)
  let cached: ReturnType<typeof block> | undefined

  function snapshot(body: Body) {
    const position = new Vector3(),
      orientation = new Quaternion(),
      inverse = new Quaternion()
    return {
      matches: () =>
        position.equals(body.position) &&
        orientation.equals(body.orientation) &&
        inverse.equals(body.inverse),
      save() {
        position.copy(body.position)
        orientation.copy(body.orientation)
        inverse.copy(body.inverse)
      },
    }
  }

  return (observe?: Observer, audited = false) => {
    // Observation blocks own their initial speed and reaction sums.
    // With locked rotations, construction also checks live spin compatibility.
    if (observe || audited || a.spinAxis || b.spinAxis) return block(j, a, b, observe, audited)
    if (cached && first.matches() && second.matches()) {
      cached.resetImpulses()
      return cached
    }
    cached = block(j, a, b)
    first.save()
    second.save()
    return cached
  }
}

export function nativeJoints(
  joints: Mount[],
  roots: Body[],
  observations: JointObserver | undefined,
  stats: ProjectionStats & { velocityPasses: number; velocityLimitHits: number },
  assembly: (b: Body) => Assembly | undefined,
) {
  const iterate = jointIterations()
  let observer: Observer | undefined
  const attached = new Set(joints.flatMap(({ config }) => [config.a, config.b]))
  const excluded = new Map<string, Set<string>>()
  const targets = new Map<string, number>()
  const pairs = joints.map((j) => {
    const c = j.config
    if (!c.contacts) {
      for (const [x, y] of [
        [c.a, c.b],
        [c.b, c.a],
      ]) {
        if (!excluded.has(x)) excluded.set(x, new Set())
        excluded.get(x)!.add(y)
      }
    }
    const motor = 'motor' in c ? c.motor : undefined
    if (motor) targets.set(j.name, 'velocity' in motor ? motor.velocity : motor.position)
    const rate = motor
      ? Math.max(motor.damping, 'stiffness' in motor ? Math.sqrt(motor.stiffness) : 0)
      : 0
    const a = roots[j.a],
      b = roots[j.b]
    return {
      j,
      a,
      b,
      rate,
      predict: motor && 'velocity' in motor && motor.predictTravel,
      tolerance: motor?.settleSpeed,
      acquire: reusableBlock(j, a, b),
      projection: { repeat: false },
    }
  })
  const predictors = pairs.filter((p) => p.predict)
  const distributed = predictors.filter((p) => p.predict === 'sustained')
  const sustained = distributed.length > 0
  function drivingBodies() {
    const driving = new Set<object>()
    for (const { a, b } of distributed)
      if (a.enabled && b.enabled) {
        if (a.invMass) driving.add(a)
        if (b.invMass) driving.add(b)
      }
    return driving
  }
  const predicted = [...new Set(predictors.flatMap(({ a, b }) => [a, b]).filter((b) => b.invMass))].map(
    (body) => ({
      body,
      velocity: new Vector3(),
      spin: new Vector3(),
      momentum: new Vector3(),
    }),
  )
  // Only the pose uses predicted motion. Restore physical momentum before
  // the actual joint solve, including for bodies whose inertia has rotated.
  function predictTravel(h: number) {
    for (const { body, velocity, spin } of predicted) {
      velocity.copy(body.velocity)
      spin.copy(body.spin)
    }
    for (const { a, b, j, acquire } of predictors)
      if (a.enabled && b.enabled) acquire().predictTravel(h, targets.get(j.name)!)
    for (const { body, spin, momentum } of predicted) {
      momentum.copy(body.spin).sub(spin)
      if (!body.spinAxis && momentum.lengthSq())
        spinMomentum(body, momentum.applyQuaternion(body.inverse)).applyQuaternion(body.orientation)
    }
  }
  function restoreTravel(h: number) {
    for (const { body, velocity, spin, momentum } of predicted) {
      if (!body.enabled) continue
      body.velocity.copy(velocity)
      if (!h) body.spin.copy(spin)
      else {
        body.velocity.addScaledVector(body.acceleration, h)
        if (momentum.lengthSq()) body.spin.sub(body.spinAxis ? momentum : torque(body, momentum))
      }
    }
  }
  const motorStart = new Map<Mount, number>()
  const start = new Map<Mount, ReturnType<typeof block>['locked']>()
  // A shared body can move again when the next mount is projected.
  // Accumulate those curvature impulses until the pose-only refinement.
  // Keep stops and inherited gap repairs out of the extra velocity passes.
  const coupled = contactGroups(pairs, ({ a, b }) => [a, b].filter((body) => body.invMass)).filter(
    (group) => group.length > 1,
  )
  for (const group of coupled) for (const pair of group) pair.projection = group[0].projection
  const initial = new Map<Body, Quaternion>()
  for (const group of coupled)
    for (const { a, b } of group)
      for (const body of [a, b]) if (!initial.has(body)) initial.set(body, new Quaternion())

  // Heavy payloads can leave a substantial residual after sequential
  // passes. Use current errors with the same starting Jacobian and inertia
  // as the earlier impulses. Stop repairs stay in the pose-only solve.
  function refineDrift(group: typeof pairs, h: number) {
    const blocks = group.map((p) => p.acquire())
    if (blocks.some((c) => c.poseError) || !blocks.some(needsCorrection)) return
    solveDisplacements(
      stats,
      (proxy) =>
        group.flatMap(({ j, a, b }, index) =>
          start.get(j)!.map((r, i) => r.equation(proxy(a), proxy(b), -blocks[index].locked[i].error)),
        ),
      { initial, h },
    )
  }
  const snapshot = typeof observations === 'object' ? observations.start : undefined
  const linked = new Set(pairs.flatMap(({ a, b }) => [a, b]).filter((b) => b.invMass))
  return {
    sustained,
    captureStart(index: number) {
      if (snapshot?.index !== index) return
      const active = new Map<string, Body>()
      for (const { a, b, j } of pairs) {
        if (!a.enabled || !b.enabled) continue
        active.set(j.config.a, a)
        active.set(j.config.b, b)
      }
      snapshot.record(
        [...active].map(([name, b]) => ({
          name,
          center: b.position.toArray(),
          orientation: b.orientation.toArray(),
        })),
      )
    },
    drivingBodies,
    travel: predictors.length ? { predictTravel, restoreTravel } : undefined,
    motorDivisions(dt: number, limit: number, minimum: number) {
      let requested = minimum,
        divisions = minimum
      for (const { a, b, j, rate, tolerance, predict, acquire } of pairs) {
        if (!rate || !a.enabled || !b.enabled) continue
        const count = Math.ceil((dt * rate) / limit)
        requested = Math.max(requested, count)
        if (count <= divisions) continue
        // Only predicted velocity motors compensate for loads during drift.
        if (
          tolerance !== undefined &&
          !a.instance.drive &&
          !b.instance.drive &&
          (predict ||
            (!(a.invMass && (a.moment || a.acceleration.lengthSq())) &&
              !(b.invMass && (b.moment || b.acceleration.lengthSq())))) &&
          acquire().settled(targets.get(j.name)!, dt, tolerance)
        )
          continue
        divisions = count
      }
      if (requested > 512)
        throw Error(
          'Native motor requires more than 512 subdivisions. Increase motorStepLimit or substeps, or reduce dt.',
        )
      return { divisions, relaxed: divisions < requested }
    },
    observe: (sink: Observer) => {
      observer = sink
    },
    isLinked: (b: object) => linked.has(b as Body),
    prepare(h: number) {
      // Apply half the external kick in the initial tangent space. Undo
      // the unconstrained kick only, since advance applies the full load.
      function kick(time: number) {
        for (const b of linked)
          if (b.enabled) {
            b.velocity.addScaledVector(b.acceleration, time)
            if (b.moment) b.spin.addScaledVector(torque(b, b.moment), time)
          }
      }
      // Predicted motors act during drift. Capture before external kicks,
      // otherwise a balanced shaft appears to absorb energy while at rest.
      if (observer) {
        motorStart.clear()
        for (const { j, a, b, acquire } of predictors)
          if (a.enabled && b.enabled) motorStart.set(j, acquire().axialSpeed!())
      }
      for (const [body, orientation] of initial) orientation.copy(body.orientation)
      kick(h / 2)
      start.clear()
      const constraints = pairs
        .filter(({ a, b }) => a.enabled && b.enabled)
        .map(({ j, acquire }) => {
          const c = acquire()
          // Re-enabling a separated mount can leave a large inherited gap.
          // Repair that gap without converting it into kinetic energy.
          if (c.locked.every((r) => Math.abs(r.error) < 1e-6)) start.set(j, c.locked)
          return c
        })
      iterate(
        h,
        constraints.map((c) => c.velocityBlock(h)),
        [],
        [],
        stats,
        () => refineLocked(h, constraints, [], stats),
      )
      kick(-h / 2)
      for (const group of coupled) {
        group[0].projection.repeat = group.every(
          ({ j, a, b }) => start.has(j) && Math.max(a.spin.length(), b.spin.length()) * h < 0.25,
        )
      }
    },
    attached: (a: Body) => attached.has(a.instance.owner),
    excluded: (a: Body, b: Body) => excluded.get(a.instance.owner)?.has(b.instance.owner),
    setTarget: (name: string, target: number) => {
      targets.set(name, target)
    },
    project(h = 0) {
      for (let pass = 0; pass < 24; pass++) {
        stats.jointProjectionPasses++
        let error = 0
        for (const { j, a, b, acquire, projection } of pairs)
          if (a.enabled && b.enabled)
            error = Math.max(
              error,
              acquire().project(
                h && (pass === 0 || (pass < 16 && projection.repeat)) ? start.get(j) : undefined,
                h,
                projection,
              ),
            )
        if (error < 1e-10) return
        if (pass === 3 && h)
          for (const group of coupled) if (group[0].projection.repeat) refineDrift(group, h)
        if (pass === 15 && pairs.length > 1)
          refinePose(
            pairs.filter(({ a, b }) => a.enabled && b.enabled).map(({ acquire }) => acquire()),
            stats,
          )
      }
      // The last pass may itself have resolved the remaining error.
      if (pairs.some(({ a, b, acquire }) => a.enabled && b.enabled && needsCorrection(acquire())))
        stats.jointProjectionLimitHits++
    },
    velocity(
      h: number,
      groups: ReturnType<typeof constraint>[][],
      index: number,
      subdivision: number,
      end: number,
      divisions: number,
      record: PhysicsInput['onJointResidual'],
    ) {
      const contacts = groups.length === 1 ? groups[0] : groups.flat()
      const sink =
        typeof observations === 'function'
          ? observations
          : observations?.atStep(index, subdivision, end, divisions)
      const active = pairs.filter(({ a, b }) => a.enabled && b.enabled)
      const capture = sink
        ? jointAudit(
            new Set(active.flatMap(({ a, b }) => [a, b]).filter((b) => b.invMass)),
            contacts,
            assembly,
          )
        : undefined
      const refinements: (() => boolean)[] = []
      if (sustained && contacts.length > 1) {
        const driving = drivingBodies()
        for (const group of groups) {
          if (
            !group.every((c) => c.sustained) ||
            !group.some((c) => driving.has(c.normal.a) || driving.has(c.normal.b))
          )
            continue
          const refine = prepareNormalRefinement(group, stats)
          if (refine) refinements.push(refine)
        }
      }
      const resting = sustained && contacts.length ? restingRows(contacts) : undefined
      const blocks = active.map(({ j, acquire }) => {
        const constraint = acquire(observer, !!sink)
        return {
          joint: j,
          constraint,
          target: targets.get(j.name),
          contactLoad: constraint.contactLoad(resting),
        }
      })
      iterate(
        h,
        blocks.map(({ constraint, target, contactLoad }) =>
          constraint.velocityBlock(h, target, contactLoad),
        ),
        contacts,
        refinements,
        stats,
        () =>
          refineLocked(
            h,
            blocks.map((b) => b.constraint),
            contacts,
            stats,
          ),
      )
      if (record)
        for (const { joint, constraint } of blocks) {
          let linear = 0,
            gapSquared = 0,
            angular = 0
          for (const row of constraint.locked) {
            const speed = row.speed()
            if (row.angular) angular += speed * speed
            else {
              linear += speed * speed
              gapSquared += row.error * row.error
            }
          }
          const excess = constraint.excess(h)
          if (joint.config.type === 'hinge') angular += excess * excess
          else linear += excess * excess
          const overrun = constraint.poseError
          record(
            index,
            subdivision,
            end / divisions,
            joint.name,
            Math.sqrt(linear),
            Math.sqrt(angular),
            Math.sqrt(gapSquared + (joint.config.type === 'slider' ? overrun * overrun : 0)),
            Math.hypot(constraint.rotationError, joint.config.type === 'hinge' ? overrun : 0),
          )
        }
      if (sink && capture && blocks.length) {
        const joints = blocks.map((b) => b.constraint.reaction(h, b.target))
        sink({ seconds: h, bodies: capture(joints), joints })
      }
      if (observer)
        for (const { constraint, joint } of blocks) constraint.report(h, motorStart.get(joint))
    },
  }
}
