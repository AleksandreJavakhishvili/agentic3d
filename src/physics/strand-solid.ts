import type { FiberProbe, FiberData } from './fiber-certificate.js'
import { Vector3, type Matrix4 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
import { firstEntry, planeSpanClear } from './strand-sweep.js'
import { massProperties } from './impulse.js'
import { sphereContact, type Solid } from './sphere-contact.js'
import { layout } from './strand-contact.js'
import type { strandReaction } from './strand-reaction.js'

const { stride, joint, tip, baseIndex, normalIndex } = layout
export const minimumRise = 0.12
const tolerance = 1e-8

// Signed distance to a convex solid minus the linearly varying radius
// is convex along the link. Its derivative brackets the deepest point,
// including interior hits where both endpoint spheres miss.
function taperedContact(
  start: Vector3,
  end: Vector3,
  radius: number,
  endRadius: number,
  solid: Solid,
  iterations = 36,
) {
  const delta = end.clone().sub(start)
  const point = new Vector3()
  function sample(t: number) {
    point.copy(start).addScaledVector(delta, t)
    const hit = sphereContact(point, radius * (1 - t) + t * endRadius, solid, Infinity)!
    return { ...hit, t, slope: hit.n.dot(delta) + radius - endRadius }
  }
  const left = sample(0)
  if (left.slope >= 0) return left
  const right = sample(1)
  if (right.slope <= 0) return right
  let lo = 0,
    hi = 1
  for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2
    const hit = sample(mid)
    if (hit.slope === 0) return hit
    if (hit.slope < 0) lo = mid
    else hi = mid
  }
  return sample((lo + hi) / 2)
}

// Rotate a link at fixed length onto the tangent plane of the obstacle.
// Purely axial compression needs a deterministic transverse direction.
function lift(origin: Vector3, end: Vector3, n: Vector3, axis: Vector3, height: number, length: number) {
  const arm = end.clone().sub(origin)
  const old = arm.dot(n)
  if (old >= height && arm.dot(axis) >= minimumRise * length) return
  // First enforce the minimum rise. If that violates the contact
  // plane, rotate onto its circle and intersect both limits if needed.
  const rise = minimumRise * length
  function rotate(normal: Vector3, target: number) {
    arm.addScaledVector(normal, -arm.dot(normal))
    if (arm.lengthSq() < 1e-22)
      arm.set(Math.abs(normal.x) < 0.8 ? 1 : 0, Math.abs(normal.x) < 0.8 ? 0 : 1, 0).cross(normal)
    arm
      .setLength(Math.sqrt(Math.max(0, length * length - target * target)))
      .addScaledVector(normal, target)
  }
  if (arm.dot(axis) < rise) rotate(axis, rise)
  if (arm.dot(n) < height) {
    const h = Math.min(length, height)
    rotate(n, h)
    if (arm.dot(axis) < rise) {
      const c = n.dot(axis)
      const tangent = n.clone().cross(axis)
      const s = tangent.length()
      if (s > 1e-10) {
        tangent.divideScalar(s)
        const x = Math.min(Math.sqrt(Math.max(0, length * length - rise * rise)), (h - c * rise) / s)
        const y =
          Math.sign(arm.dot(tangent) || 1) *
          Math.sqrt(Math.max(0, length * length - rise * rise - x * x))
        arm
          .copy(axis)
          .multiplyScalar(rise)
          .addScaledVector(tangent, y)
          .addScaledVector(axis.clone().cross(tangent), x)
      }
    }
  }
  end.copy(origin).add(arm)
}

type Layer = {
  name: string
  body?: number
  driven?: Matrix4
  radius: number
  rootRadius: number
  settings: {
    ccd?: boolean
    solidContacts?: string[]
    relativeMass?: number
    collisionIterations?: number
  }
  system: { data: Float64Array; velocity?: Float64Array; correct(): void; restoreVelocity(): void }
}
type Witness = { body: string; link: number; t: number; depthMm: number; substep: number }
export function strandSolids(
  input: PhysicsInput,
  solver: Solver,
  disabled: ReadonlySet<string>,
  layer: Layer,
  reaction?: ReturnType<typeof strandReaction>,
) {
  const names = layer.settings.solidContacts
  if (!names) return
  const { data, velocity } = layer.system
  const continuous = !!layer.settings.ccd
  const previous = new Float64Array((data.length / stride) * (continuous ? 9 : 3))
  const oldJoints = previous.length / 3,
    oldTips = oldJoints * 2
  const obstacles = names.map((name) => {
    const index = input.instances.findIndex((v) => v.name === name)
    const instance = input.instances[index]
    const { radius, bound } = massProperties(instance.config, instance.half)
    return {
      index,
      instance,
      radius,
      bound,
      before: undefined as ReturnType<Solver['motion']> | undefined,
    }
  })
  let peak: Witness | undefined
  let firstSweep:
    | { lowerFraction: number; fraction: number; link: number; t: number; body: string; substep: number }
    | undefined
  let sweepLimitHits = 0,
    sweptCorrections = 0
  let corrections = 0
  const targets = new Set<string>()
  const impulses = new Map<string, Vector3>()
  const mid = new Vector3(),
    end = new Vector3(),
    base = new Vector3()
  function reset() {
    corrections = 0
    firstSweep = undefined
    sweepLimitHits = sweptCorrections = 0
    peak = undefined
    targets.clear()
    impulses.clear()
  }
  type Obstacle = (typeof obstacles)[number] & ReturnType<Solver['motion']>
  function impact(
    motion: Obstacle,
    j: number,
    i: number,
    side: number,
    t: number,
    n: Vector3,
    point: Vector3,
  ) {
    const { instance, index } = motion
    const p = 1 - t,
      q = side ? t : 0
    const root = !side ? reaction?.root(layer.body, data, j + baseIndex, t, layer.name) : undefined
    const target = reaction
      ? { body: index, weight: -1, point, dynamic: instance.config.type === 'dynamic' }
      : undefined
    const response = reaction?.response(n, root, target, layer.settings.relativeMass ?? 1)
    const v = new Vector3().fromArray(velocity!, 6 * i).multiplyScalar(p)
    if (side) v.addScaledVector(new Vector3().fromArray(velocity!, 6 * i + 3), q)
    else if (!root?.dynamic || layer.driven) {
      const old = root?.dynamic
        ? base.clone().applyMatrix4(layer.driven!)
        : new Vector3().fromArray(previous, 3 * i)
      v.addScaledVector(base.clone().sub(old), t)
    }
    if (!target?.dynamic) {
      const surface = motion.spin.clone().cross(point.clone().sub(motion.position)).add(motion.velocity)
      v.addScaledVector(surface, -input.dt)
    }
    const speed = v.dot(n) + (response?.speed ?? 0)
    const inv = p * p + q * q + (response?.inverseMass ?? 0)
    if (speed < 0 && inv > 1e-12) {
      const impulse = -speed / inv
      const physical = response?.apply(impulse)
      if (target?.dynamic && physical !== undefined) {
        const delta = impulses.get(instance.name) ?? new Vector3()
        delta.addScaledVector(n, -physical)
        impulses.set(instance.name, delta)
      }
      for (let k = 0; k < 3; k++) {
        const push = n.getComponent(k) * impulse
        velocity![6 * i + k] += p * push
        velocity![6 * i + 3 + k] += q * push
      }
    }
  }
  function project(j: number, n: Vector3, plane: number) {
    const axis = new Vector3().fromArray(data, j + normalIndex)
    const c = n.dot(axis)
    const reach =
      c >= minimumRise
        ? 1
        : c * minimumRise + Math.sqrt(Math.max(0, (1 - c * c) * (1 - minimumRise ** 2)))
    const jointHeight = plane + Math.max(layer.radius, -reach * data[j + 1]) - n.dot(base)
    lift(base, mid, n, axis, jointHeight, data[j])
    end
      .fromArray(data, j + tip)
      .sub(mid)
      .setLength(data[j + 1])
      .add(mid)
    lift(mid, end, n, axis, plane - n.dot(mid), data[j + 1])
    end.toArray(data, j + tip)
    mid.toArray(data, j + joint)
  }
  // Interpolate each link linearly in world space. In the translating
  // center frame the maximum endpoint speed bounds every link point.
  // Rotation adds at most the solid's bounding radius times the arc.
  function sweep(index: number, count: number, probe?: FiberProbe) {
    if (layer.body !== undefined && disabled.has(input.instances[layer.body].name)) return
    const fromJoint = new Vector3(),
      fromEnd = new Vector3(),
      a = new Vector3(),
      b = new Vector3()
    const drift = new Vector3(),
      jointTravel = new Vector3(),
      relative = new Vector3()
    let changed = false
    for (const obstacle of obstacles) {
      const { before, instance, bound, radius } = obstacle
      if (!before || disabled.has(instance.name)) continue
      let observation: FiberData | undefined
      const watched = probe?.entity === layer.name && probe.body === instance.name ? probe : undefined
      const motion = solver.motion(obstacle.index)
      const target = { ...obstacle, ...motion }
      const solid: Solid = {
        ...target,
        position: motion.position.clone(),
        orientation: motion.orientation.clone(),
        inverse: motion.orientation.clone().invert(),
      }
      drift.subVectors(motion.position, before.position)
      const arc = radius ? 0 : before.orientation.angleTo(motion.orientation) * bound
      for (let j = 0, i = 0; j < data.length; j += stride, i++) {
        mid.fromArray(data, j + joint)
        fromJoint.fromArray(previous, oldJoints + 3 * i)
        // Record before culling so even a broad-phase miss can be checked.
        if (watched && Math.floor(watched.link / 2) === i) {
          const upper = watched.link % 2
          observation = {
            entity: layer.name,
            body: instance.name,
            link: watched.link,
            tick: watched.tick,
            substep: index + 1,
            substeps: count,
            radius,
            jointRadius: layer.radius,
            endRadius: upper ? 0 : layer.rootRadius,
            before: {
              joint: fromJoint.toArray(),
              end: fromEnd.fromArray(previous, (upper ? oldTips : 0) + 3 * i).toArray(),
              center: before.position.toArray(),
            },
            after: {
              joint: mid.toArray(),
              end: end.fromArray(data, j + (upper ? tip : baseIndex)).toArray(),
              center: motion.position.toArray(),
            },
          }
        }
        const translation = jointTravel.subVectors(mid, fromJoint).sub(drift).length()
        const reach = Math.max(data[j], data[j + 1]) + layer.rootRadius
        if (mid.distanceToSquared(motion.position) > (bound + reach + translation) ** 2) continue
        // The joint encloses both links throughout the interpolated path.
        solid.position.copy(motion.position)
        solid.orientation.copy(motion.orientation)
        solid.inverse.copy(motion.orientation).invert()
        if (!sphereContact(mid, reach + translation + arc, solid)) continue
        base.fromArray(data, j + baseIndex)
        let earliest:
          | {
              lower: number
              time: number
              side: number
              t: number
              n: Vector3
              arm: Vector3
              finalNormal: Vector3
              plane: number
            }
          | undefined
        for (let side = 0; side < 2; side++) {
          fromEnd.fromArray(previous, (side ? oldTips : 0) + 3 * i)
          end.fromArray(data, j + (side ? tip : baseIndex))
          const travel =
            Math.max(translation, relative.subVectors(end, fromEnd).sub(drift).length()) + arc
          const selected = observation?.link === 2 * i + side ? observation : undefined
          if (!travel && !selected) continue
          const endRadius = side ? 0 : layer.rootRadius
          const sample = (time: number) => {
            a.lerpVectors(fromJoint, mid, time)
            b.lerpVectors(fromEnd, end, time)
            solid.position.lerpVectors(before.position, motion.position, time)
            solid.orientation.slerpQuaternions(before.orientation, motion.orientation, time)
            solid.inverse.copy(solid.orientation).invert()
            return taperedContact(a, b, layer.radius, endRadius, solid, 48)
          }
          function measure(time: number) {
            const { n, t, overlap } = sample(time)
            const gap = tolerance - overlap
            // A supporting plane also bounds grazing motion. Distances
            // from the two link ends to this plane vary linearly under
            // translation. Allow the full angular travel in either direction.
            const slope = n.dot(b) - n.dot(a) + layer.radius - endRadius
            const left = gap - t * slope,
              right = gap + (1 - t) * slope
            const va = n.dot(jointTravel),
              vb = n.dot(relative)
            const duration = (d: number, speed: number) =>
              d <= 0 ? 0 : speed <= 0 ? Infinity : d / speed
            return {
              gap,
              left,
              right,
              va,
              vb,
              forward: Math.min(duration(left, arc - va), duration(right, arc - vb)),
              backward: Math.min(duration(left, arc + va), duration(right, arc + vb)),
            }
          }
          const start = measure(0)
          // The endpoint pass handles a link already embedded at spawn.
          if (start.gap < 0 && selected) throw Error('Fiber certificate requires a separated start')
          if (start.gap < 0 || start.forward >= 1) continue
          const result = firstEntry(
            measure,
            travel,
            start,
            measure(1),
            (l, r, width) =>
              l.gap + r.gap >= width * travel ||
              l.forward + r.backward >= width ||
              (planeSpanClear(l.left, r.left, width * (r.va - l.va + 2 * arc)) &&
                planeSpanClear(l.right, r.right, width * (r.vb - l.vb + 2 * arc))),
            42,
          )
          if (result?.limited) {
            sweepLimitHits++
            if (selected) throw Error('Fiber search unresolved. Reduce the substep duration.')
          }
          if (result?.fraction === undefined) continue
          const { fraction: time, lower } = result
          if (!selected && earliest && earliest.time <= time) continue
          const { n, t } = sample(time)
          if (selected) selected.entry = { lower, upper: time, t }
          if (earliest && earliest.time <= time) continue
          const arm = a
            .clone()
            .lerp(b, t)
            .sub(solid.position)
            .addScaledVector(n, -(layer.radius * (1 - t) + endRadius * t))
          // Carry the incoming support plane with the rigid pose for
          // the remaining motion. A sphere's rotation has no effect.
          const turn = motion.orientation.clone().multiply(solid.inverse)
          const finalNormal = radius ? n : n.clone().applyQuaternion(turn)
          const plane = finalNormal.dot(motion.position) + n.dot(arm)
          earliest = { lower, time, side, n, t, arm, finalNormal, plane }
        }
        if (!earliest) continue
        const { time, side, n, t, arm, finalNormal, plane } = earliest
        const fraction = (index + time) / count
        if (!firstSweep || fraction < firstSweep.fraction)
          firstSweep = {
            lowerFraction: (index + earliest.lower) / count,
            body: instance.name,
            link: 2 * i + side,
            t,
            fraction,
            substep: index + 1,
          }
        targets.add(instance.name)
        corrections++
        sweptCorrections++
        impact(target, j, i, side, t, n, arm.add(motion.position))
        project(j, finalNormal, plane)
        changed = true
      }
      if (observation) watched?.record(observation)
    }
    if (changed) layer.system.correct()
  }
  function scan(substep: number, inspect: boolean, pass = 0) {
    let worst: Witness | undefined
    if (layer.body !== undefined && disabled.has(input.instances[layer.body].name)) return
    for (const obstacle of obstacles) {
      const { index, instance } = obstacle
      if (disabled.has(instance.name)) continue
      const motion = solver.motion(index)
      const solid = { ...motion, ...obstacle, inverse: motion.orientation.clone().invert() }
      for (let j = 0, i = 0; j < data.length; j += stride, i++) {
        mid.fromArray(data, j + joint)
        const reach = layer.rootRadius + Math.max(data[j], data[j + 1])
        if (mid.distanceToSquared(motion.position) > (obstacle.bound + reach) ** 2) continue
        if (!sphereContact(mid, reach, solid)) continue
        base.fromArray(data, j + baseIndex)
        for (let side = 0; side < 2; side++) {
          if (side) end.fromArray(data, j + tip)
          else end.copy(base)
          const endRadius = side ? 0 : layer.rootRadius
          const { n, t, overlap } = taperedContact(mid, end, layer.radius, endRadius, solid)
          if (overlap <= tolerance) continue
          const witness = { body: instance.name, link: 2 * i + side, t, depthMm: overlap, substep }
          if (!worst || overlap > worst.depthMm) worst = witness
          if (inspect) continue
          targets.add(instance.name)
          corrections++
          if (!peak || peak.depthMm < overlap) peak = witness
          const p = 1 - t
          const point = mid
            .clone()
            .lerp(end, t)
            .addScaledVector(n, -layer.radius * p - endRadius * t)
          impact(solid, j, i, side, t, n, point)
          // Both ends must clear the same supporting plane. If the tip
          // cannot rotate far enough inside the tilt limit, lower the joint.
          // A deep intersection can point toward a face on the far
          // side of the solid. Retry against the pin's separating plane.
          let plane = n.dot(point) + overlap
          if (pass > 0 || (!side && n.dot(base) < plane + layer.rootRadius)) {
            const pin = sphereContact(base, 0, solid, Infinity)!
            if (pin.overlap < 0) {
              n.copy(pin.n)
              plane = n.dot(base) + pin.overlap
            }
          }
          project(j, n, plane)
        }
      }
    }
    return worst
  }
  let last = 0
  return {
    capture() {
      if (continuous) for (const obstacle of obstacles) obstacle.before = solver.motion(obstacle.index)
      for (let j = 0, k = 0; j < data.length; j += stride, k += 3) {
        base.fromArray(data, j + baseIndex).toArray(previous, k)
        if (continuous) {
          mid.fromArray(data, j + joint).toArray(previous, oldJoints + k)
          end.fromArray(data, j + tip).toArray(previous, oldTips + k)
        }
      }
    },
    solve(index: number, count: number, probe?: FiberProbe) {
      if (index === 0) reset()
      last = index + 1
      if (continuous) sweep(index, count, probe)
      for (let pass = 0; pass < (layer.settings.collisionIterations ?? 4); pass++) {
        if (!scan(last, false, pass)) break
        layer.system.correct()
      }
      layer.system.restoreVelocity()
    },
    reset(index: number) {
      if (index === layer.body || obstacles.some((o) => o.index === index)) {
        reset()
        last = 0
      }
    },
    summary() {
      const residual = scan(last, true)
      return {
        solidContact: {
          corrections,
          bodies: [...targets],
          ...(continuous
            ? {
                sweepLimitHits,
                sweptCorrections,
                ...(firstSweep ? { firstSweep: { ...firstSweep } } : {}),
              }
            : {}),
          ...(peak ? { peak: { ...peak } } : {}),
          ...(residual ? { residual } : {}),
          ...(impulses.size
            ? {
                impulseKgMmS: Object.fromEntries(
                  Array.from(impulses, ([name, p]) => [name, p.toArray()]),
                ),
              }
            : {}),
        },
      }
    },
  }
}
