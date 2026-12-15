import type { projectionCounters } from './joint-residual.js'
import { contactGroups, type jointContacts } from './contact-groups.js'
import { correctRows, type CoupledMotor } from './friction-block.js'
import type { ElasticRow } from './normal-block.js'
import { packInertia } from './motion.js'
import { fixedBatch, variableBatch } from './rigid-runtime.js'
import { indexContacts, packContactAxes, packContactState, readContacts, type BodyIds } from './relax.js'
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

// The binding is scratch space. Blocks keep their own pose and row snapshots
// because other mounts can run before these rows are projected or packed.
let mountBatch: ReturnType<typeof fixedBatch> | undefined
const mountKind = { ball: 0, fixed: 1, hinge: 2, slider: 3 }
function prepareMount(j: Mount, a: Body, b: Body) {
  const batch = (mountBatch ??= fixedBatch('mount_v1', 240))
  const input = batch.packet
  input[0] = mountKind[j.config.type]
  function endpoint(body: Body, offset: Vector3, frame: Quaternion, at: number) {
    packInertia(body, input, at)
    input[at + 22] = body.invMass
    body.orientation.toArray(input, at + 23)
    body.position.toArray(input, at + 27)
    body.spin.toArray(input, at + 30)
    offset.toArray(input, at + 33)
    frame.toArray(input, at + 36)
  }
  endpoint(a, j.offsetA, j.frameA, 1)
  endpoint(b, j.offsetB, j.frameB, 41)
  const status = batch.run()
  if (status === -2) throw Error('Singular joint ' + j.name)
  if (status === -3) throw Error('Joint motion conflicts with rotationAxis: ' + j.name)
  if (status === -4) throw Error('Hinge axis blocked by rotationAxis: ' + j.name)
  if (status !== 0) throw Error('Invalid joint geometry: ' + j.name)
  return batch.packet
}

function block(j: Mount, a: Body, b: Body, observe?: Observer, audited = false) {
  const { config, frameA, frameB, offsetA, offsetB } = j
  const packet = prepareMount(j, a, b)
  const armA = new Vector3().fromArray(packet, 81)
  const rb = new Vector3().fromArray(packet, 84)
  const freeAxis = audited ? new Vector3().fromArray(packet, 87) : undefined
  const relative = new Quaternion().fromArray(packet, 90)
  const value = config.type === 'slider' ? packet[94] : hingeAngle(relative)
  const reaction = audited ? { linear: new Vector3(), couple: new Vector3() } : undefined
  const count = packet[95]
  const basis = packet.slice(96, 96 + 22 * (count + Number('axis' in config)))
  function row(i: number) {
    const start = i * 22
    const angular = packet[229 + i * 2] === 1
    const error = packet[228 + i * 2]
    function product(k: number, v: Vector3) {
      const j = start + k
      return basis[j] * v.x + basis[j + 1] * v.y + basis[j + 2] * v.z
    }
    const dot = (x: Change): number =>
      product(0, x.linear) * (a.invMass + b.invMass) + product(3, x.first) + product(6, x.second)
    const response: Change = {
      linear: new Vector3().fromArray(basis, start + 9),
      first: new Vector3().fromArray(basis, start + 12),
      second: new Vector3().fromArray(basis, start + 15),
    }
    const diagonal = basis[start + 18]
    const couple = audited ? new Vector3().fromArray(basis, start + 19) : undefined
    function speed() {
      return product(0, b.velocity) - product(0, a.velocity) + product(3, a.spin) + product(6, b.spin)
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
      const direction = new Vector3().fromArray(basis, start + (angular ? 6 : 0))
      if (sign < 0) direction.negate()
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
    return { response, diagonal, dot, speed, push, error, angular, equation }
  }
  const locked: ReturnType<typeof row>[] = []
  for (let i = 0; i < count; i++) locked.push(row(i))
  const axial = 'axis' in config ? row(locked.length) : undefined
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
  function equations(left: Body, right: Body, h?: number) {
    const rows = locked.map((r) => r.equation(left, right, h ? 0 : -r.error))
    if (h && axial && driveCap) {
      // Rust updates the nonlinear tangent on each trial.
      const target = integrated ? 0 : driveTarget / driveGain
      const r = axial.equation(left, right, target, 0, applied / axial.diagonal, driveCap)
      r.compliance = integrated ? 0 : axial.diagonal / (h * driveGain)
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
    coupledMotor(first: number) {
      if (!integrated || !driveCap || !axial || !motor) return
      const terms = restingKick ?? []
      return {
        values: [
          first + locked.length,
          axial.diagonal,
          driveGain,
          driveTarget,
          driveSpeed,
          axialAcceleration(axial.response),
          motor.maxEffort * axial.diagonal,
          applied,
          stopped,
          driveLoad,
          Number(!!limits),
          terms.length,
        ],
        terms,
        commit(p: Float64Array, at: number) {
          applied = p[at + 7]
          stopped = p[at + 8]
          driveLoad = p[at + 9]
        },
      }
    },
    equations,
    excess,
    get rotationError() {
      return jointRotationError(relative, config.type)
    },
    poseError: limits ? Math.abs(value - clamp(value, ...limits)) : 0,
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
    sampleDrive(p: Float64Array, at: number, target: number, tolerance: number) {
      if (!axial || !motor) return
      p[at + 2] = tolerance
      p[at + 3] = axial.speed()
      p[at + 4] = target
      p[at + 5] = value
      p[at + 6] = 'velocity' in motor && motor.predictTravel ? axialAcceleration(axial.response) : 0
      p[at + 7] = motor.maxEffort * axial.diagonal
      p[at + 8] = Number(config.type === 'hinge')
      p[at + 9] = Number(!!limits)
      p[at + 10] = limits?.[0] ?? 0
      p[at + 11] = limits?.[1] ?? 0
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
        armA: armA.toArray(),
        armB: rb.toArray(),
        axis: freeAxis!.toArray(),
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
      // An inactive predicted drive still needs its limit checked after the sweep.
      const observed = axis ?? (limits ? axial : undefined)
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
        size: 15 + 22 * (locked.length + Number(!!observed)) + 2 * load.length,
        pack(p: Float64Array, at: number, ids: BodyIds, slots: Map<ContactRow, number>) {
          p.set(
            [
              ids.get(a)!,
              ids.get(b)!,
              a.invMass,
              b.invMass,
              locked.length,
              axis ? (coupled ? 2 : 1) : observed ? 3 : 0,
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
          const length = 22 * (locked.length + Number(!!observed))
          p.set(length === basis.length ? basis : basis.subarray(0, length), at)
          at += length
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
type VelocityBlock = ReturnType<JointBlock['velocityBlock']>

// Batch a complete interval. Only the coupled block corrections interrupt
// the Rust iteration loop. Write their corrected velocities back on resume.
function jointIterations() {
  let batch: ReturnType<typeof variableBatch> | undefined
  const slots = new Map<ContactRow, number>()
  return (
    h: number,
    blocks: VelocityBlock[],
    contacts: Contact[],
    refinements: number[],
    stats: RefinementStats & { velocityPasses: number; velocityLimitHits: number },
    correct: (plan: Float64Array) => void,
  ) => {
    if (!blocks.length && !contacts.length) return
    batch ??= variableBatch('joint_v3')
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
    const trailer = jointState + 11 * blocks.length
    const plan = trailer + 2 + refinements.length
    let packet = batch.resize(plan + 1 + blocks.length + contacts.length)
    packet.set(refinements, trailer + 2)
    const first = contacts.length || blocks.length > 1 ? 16 : 1
    packet.set([contacts.length, ids.size, blocks.length, h, 0, first, refinements.length / 2, loads, 0])
    let offset = geometry
    for (const block of blocks) {
      block.pack(packet, offset, ids, slots)
      offset += block.size
    }
    if (slots.size) slots.clear()
    // Refinements change impulses and velocities but preserve contact axes.
    packContactAxes(contacts, ids, packet, 9)
    for (let i = 0; i < blocks.length; i++) blocks[i].write(packet, jointState + 11 * i)
    for (;;) {
      packContactState(contacts, ids, packet, loads)
      const result = batch.run()
      packet = batch.packet
      if (result < 0) throw Error('Invalid rigid joint iteration packet')
      readContacts(contacts, ids, packet, loads)
      stats.normalBlocks += packet[trailer]
      stats.peakFactorEntries = Math.max(stats.peakFactorEntries, packet[trailer + 1])
      for (let i = 0; i < blocks.length; i++) blocks[i].read(packet, jointState + 11 * i)
      if (packet[plan]) correct(packet.subarray(plan + 1, plan + 1 + packet[plan]))
      if (!contacts.length) return
      if (result || packet[5] === 128) {
        stats.velocityPasses += result || 128
        if (!result) stats.velocityLimitHits++
        return
      }
      for (let i = 0; i < blocks.length; i++) blocks[i].write(packet, jointState + 11 * i)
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
  const rows = build(proxy)
  if (!correctRows(rows, [], stats)) {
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

// Keep all constraints that share moving bodies in the same system.
// Fixed supports do not couple otherwise independent mechanisms.
function refineLocked(
  plan: Float64Array,
  h: number,
  constraints: JointBlock[],
  contacts: Contact[],
  stats: RefinementStats,
) {
  // Signed one-based indices into joints followed by contacts. Negative
  // entries start a component in the solver's breadth-first order.
  let at = 0
  while (at < plan.length) {
    const group: JointBlock[] = [],
      hits: Contact[] = []
    do {
      const index = Math.abs(plan[at++]) - 1
      if (index < constraints.length) group.push(constraints[index])
      else hits.push(contacts[index - constraints.length])
    } while (at < plan.length && plan[at] > 0)
    if (!correctIsland(group, h, hits, stats)) continue
    if (stats && hits.length) {
      if (hits.some((c) => c.friction > 0)) stats.frictionBlocks++
      else stats.normalBlocks++
    }
  }
}
function correctIsland(group: JointBlock[], h: number, contacts: Contact[], stats: RefinementStats) {
  const rows: ReturnType<JointBlock['equations']> = []
  const motors: CoupledMotor[] = []
  for (const c of group) {
    const motor = c.coupledMotor(rows.length)
    if (motor) motors.push(motor)
    rows.push(...c.equations(c.a, c.b, h))
  }
  return correctRows(rows, contacts, stats, h, motors)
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
    const a = roots[j.a],
      b = roots[j.b]
    return {
      j,
      a,
      b,
      motor,
      predict: motor && 'velocity' in motor && motor.predictTravel,
      tolerance: motor?.settleSpeed,
      acquire: reusableBlock(j, a, b),
      projection: { repeat: false },
    }
  })
  const motors = pairs.filter((p) => p.motor)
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
    motorCount: motors.length,
    sampleMotor(index: number, p: Float64Array, at: number) {
      const { a, b, j, motor, tolerance, predict, acquire } = motors[index]
      p[at] = p[at + 1] = 0
      p[at + 2] = -1
      if (!motor || !a.enabled || !b.enabled) return
      p[at] = motor.damping
      p[at + 1] = 'stiffness' in motor ? motor.stiffness : -1
      // Only predicted velocity motors compensate for loads during drift.
      if (
        tolerance !== undefined &&
        !a.instance.drive &&
        !b.instance.drive &&
        (predict ||
          (!(a.invMass && (a.moment || a.acceleration.lengthSq())) &&
            !(b.invMass && (b.moment || b.acceleration.lengthSq()))))
      )
        acquire().sampleDrive(p, at, targets.get(j.name)!, tolerance)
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
        (plan) => refineLocked(plan, h, constraints, [], stats),
      )
      kick(-h / 2)
      for (const group of coupled) {
        group[0].projection.repeat = group.every(
          ({ j, a, b }) => start.has(j) && Math.max(a.spin.length(), b.spin.length()) * h < 0.25,
        )
      }
    },
    attached: (a: Body) => attached.has(a.instance.owner),
    exclusions: excluded,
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
      { contacts, refinements }: ReturnType<typeof jointContacts>,
      index: number,
      subdivision: number,
      end: number,
      divisions: number,
      record: PhysicsInput['onJointResidual'],
    ) {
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
        (plan) =>
          refineLocked(
            plan,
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
