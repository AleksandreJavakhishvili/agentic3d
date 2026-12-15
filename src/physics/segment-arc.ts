import { Quaternion, Vector3 } from 'three'
import { taperedContact, type Solid } from './sphere-contact.js'
import { firstEntry } from './strand-sweep.js'
import type { Collider } from './query.js'
import { fitted } from './shape-casts.js'
import { angle, chordError, orbit } from './rotation-sweep.js'

// Linear motion of pivots, shortest-arc interpolation of both
// orientations. Work relative to the target to keep the gap well scaled.
export function segmentArc(
  {
    origin,
    motion,
    offset = new Vector3(),
    direction = new Vector3(),
    range = 0,
    turn,
    sourcePath,
    thickness = 0,
  }: {
    origin: Vector3
    motion: Vector3
    direction?: Vector3
    range?: number
    offset?: Vector3
    turn?: Quaternion
    sourcePath?: ReturnType<typeof orbit>
    thickness?: number
  },
  target: Collider,
  next: Collider,
) {
  const targetPath = orbit(target, next)
  const travel = next.center.clone().sub(target.center)
  const relative = motion.clone().sub(travel)
  const base = origin.clone().sub(target.center).sub(offset)
  const shape = target.ball ? 'sphere' : target.box ? 'box' : 'cylinder'
  const reach = target.half.length()
  // A distant beam tip can never be the first contact. Truncate before
  // computing the angular displacement bound, even for very long scans.
  const maxCenter =
    Math.max(base.length(), base.clone().add(relative).length()) +
    (sourcePath?.deviation ?? 0) +
    (targetPath?.deviation ?? 0)
  const length = Math.min(range, maxCenter + offset.length() + reach + thickness)
  const arm = offset.clone().addScaledVector(direction, length)
  const radius = Math.max(offset.length(), arm.length())
  const mountAngle = turn ? angle(turn) : 0
  const targetAngle = target.ball ? 0 : angle(next.rotation.clone().multiply(target.inverse))
  const speed =
    relative.length() +
    mountAngle * radius +
    targetAngle * reach +
    (sourcePath?.speed ?? 0) +
    (targetPath?.speed ?? 0)
  const curvature =
    mountAngle ** 2 * radius +
    targetAngle ** 2 * reach +
    (sourcePath?.curvature ?? 0) +
    (targetPath?.curvature ?? 0)
  const roundoff = 32 * Number.EPSILON * (maxCenter + radius + reach)
  const tolerance = Math.max(1e-10, 4 * roundoff)
  const instance = { half: target.half, config: { shape } } satisfies Solid['instance']
  const position = new Vector3()
  function sample(time: number) {
    const start = base.clone().addScaledVector(relative, time)
    if (sourcePath) start.add(sourcePath.correction(time))
    if (targetPath) start.sub(targetPath.correction(time))
    const end = start.clone()
    const rotation = turn ? new Quaternion().slerp(turn, time) : undefined
    start.add(rotation ? offset.clone().applyQuaternion(rotation) : offset)
    end.add(rotation ? arm.clone().applyQuaternion(rotation) : arm)
    const orientation = target.rotation.clone().slerp(next.rotation, time).normalize()
    const inverse = orientation.clone().invert()
    const solid = { instance, position, orientation, inverse, radius: target.ball ?? 0 }
    const contact = taperedContact(start, end, thickness, thickness, solid, 52)
    // For an interior closest point the separating plane is parallel
    // to the beam. Cancel the residual slope from locating a sharp edge.
    if (contact.t > 0 && contact.t < 1) {
      const axis = end.clone().sub(start).normalize()
      const projected = contact.n.clone().addScaledVector(axis, -contact.n.dot(axis))
      if (projected.lengthSq() > 0.99) contact.n.copy(projected.normalize())
    }
    const convex = fitted({ ...target, rotation: orientation, inverse })
    const separation = (axis: Vector3) =>
      Math.min(start.dot(axis), end.dot(axis)) -
      convex.support(axis).dot(axis) -
      convex.radius -
      thickness
    return { start, end, contact, separation, gap: -contact.overlap - tolerance }
  }
  type Sample = ReturnType<typeof sample>
  function clear(a: Sample, b: Sample, width: number) {
    // Each material point's projection departs from its endpoint chord
    // by at most peak acceleration times width squared divided by eight.
    const error = chordError(curvature, width) + tolerance
    for (const n of [a.contact.n, b.contact.n]) {
      if (a.separation(n) > error && b.separation(n) > error) return true
    }
    // Near an edge a single face normal may fail to separate the segment.
    // The minimum signed distance is still Lipschitz in relative motion.
    return a.gap + b.gap > speed * width + 2 * roundoff
  }
  const start = sample(0)
  if (start.gap <= 0) return null
  const entry = firstEntry(sample, speed, start, sample(1), clear, 48, 38)
  if (!entry) return null
  if (entry.limited || entry.fraction === undefined)
    throw Error('Rotating segment search did not converge. Increase physics substeps.')
  const time = entry.fraction
  const { start: a, end: b, contact } = sample(time)
  const center = target.center.clone().addScaledVector(travel, time)
  if (targetPath) center.add(targetPath.correction(time))
  return {
    time,
    distance: length * contact.t,
    point: a.lerp(b, contact.t).addScaledVector(contact.n, -thickness).add(center).toArray(),
    normal: contact.n.toArray(),
  }
}
