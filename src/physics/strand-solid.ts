import { Vector3, type Matrix4 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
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
function taperedContact(start: Vector3, end: Vector3, radius: number, endRadius: number, solid: Solid) {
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
  for (let i = 0; i < 36; i++) {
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
  settings: { solidContacts?: string[]; relativeMass?: number; collisionIterations?: number }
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
  const previous = new Float64Array((data.length / stride) * 3)
  const obstacles = names.map((name) => {
    const index = input.instances.findIndex((v) => v.name === name)
    const instance = input.instances[index]
    const { radius, bound } = massProperties(instance.config, instance.half)
    return { index, instance, radius, bound }
  })
  let peak: Witness | undefined
  let corrections = 0
  const targets = new Set<string>()
  const impulses = new Map<string, Vector3>()
  const mid = new Vector3(),
    end = new Vector3(),
    base = new Vector3()
  function reset() {
    corrections = 0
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
      }
    }
    return worst
  }
  let last = 0
  return {
    capture() {
      for (let j = 0, k = 0; j < data.length; j += stride, k += 3)
        base.fromArray(data, j + baseIndex).toArray(previous, k)
    },
    solve(index: number) {
      if (index === 0) reset()
      last = index + 1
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
