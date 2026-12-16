import { Vector3, Quaternion } from 'three'
import { sweepConvex, type Convex } from './convex-cast.js'
import { candidateDistance, type Collider } from './query.js'
import { sameOrientation } from './collider.js'
import { fitted } from './shape-casts.js'

// atan2 retains tiny turns whose quaternion scalar rounds to one.
export function angle(q: Quaternion) {
  return 2 * Math.atan2(Math.hypot(q.x, q.y, q.z), Math.abs(q.w))
}

// Maximum deviation of a rotating material point from its endpoint chord.
export function chordError(curvature: number, width: number) {
  return (curvature * width * width) / 8
}

// Add the difference between an arm's circular arc and its endpoint
// chord to the measured center motion. This keeps both sampled poses exact.
export function pivotTurn(start: Collider, end: Collider) {
  const arm = start.arm
  if (!arm || sameOrientation(start.rotation, end.rotation)) return
  const turn = end.rotation.clone().multiply(start.inverse).normalize()
  return { arm, turn }
}

export function orbit(start: Collider, end: Collider) {
  const pivot = pivotTurn(start, end)
  if (!pivot) return
  const { arm, turn } = pivot
  const chord = arm.clone().applyQuaternion(turn).sub(arm)
  const speed = angle(turn) * arm.length()
  const curvature = angle(turn) * speed
  return {
    speed: speed + chord.length(),
    curvature,
    deviation: chordError(curvature, 1),
    correction(t: number) {
      if (t === 0 || t === 1) return new Vector3()
      return arm
        .clone()
        .applyQuaternion(new Quaternion().slerp(turn, t))
        .sub(arm)
        .addScaledVector(chord, -t)
    },
  }
}

type Pose = Collider & { shape: Convex }
const zero = new Vector3()
const forward = new Vector3(1, 0, 0)

function intermediate(start: Pose, end: Pose, t: number) {
  const rotation = start.rotation.clone().slerp(end.rotation, t).normalize()
  return fitted({ ...start, rotation, inverse: rotation.clone().invert() })
}

// Only a yes/no witness is needed for a transient sensor event. Both
// endpoints have already been checked. Use relative coordinates so that
// translating both shapes together never enlarges the swept volume.
export function rotatingOverlap(a: Pose, b: Pose, nextA: Pose, nextB: Pose) {
  const start = a.center.clone().sub(b.center)
  const end = nextA.center.clone().sub(nextB.center)
  const motion = end.clone().sub(start)
  const extent = a.shape.bound + b.shape.bound
  const pathA = orbit(a, nextA),
    pathB = orbit(b, nextB)
  const deviation = (pathA?.deviation ?? 0) + (pathB?.deviation ?? 0)
  const range = motion.length()
  if (candidateDistance(a.center, motion.normalize(), range, b, a.shape.bound + deviation) === null)
    return false
  const turnA = nextA.rotation.clone().multiply(a.inverse)
  const turnB = nextB.rotation.clone().multiply(b.inverse)
  const curvatureA = angle(turnA) ** 2 * a.shape.bound + (pathA?.curvature ?? 0)
  const curvatureB = angle(turnB) ** 2 * b.shape.bound + (pathB?.curvature ?? 0)
  const curvature = curvatureA + curvatureB
  const axis = (q: Quaternion) => new Vector3(q.x, q.y, q.z).normalize()
  const axisA = axis(turnA),
    axisB = axis(turnB)
  function sample(t: number, left: Convex, right: Convex) {
    const offset = start.clone().lerp(end, t)
    if (pathA) offset.add(pathA.correction(t))
    if (pathB) offset.sub(pathB.correction(t))
    return {
      t,
      offset,
      support(n: Vector3) {
        return left.support(n).sub(right.support(n.clone().negate())).add(offset)
      },
    }
  }
  type Sample = ReturnType<typeof sample>
  const point: Convex = { radius: 0, bound: 0, support: () => new Vector3() }
  let budget = 1024
  function search(lo: Sample, hi: Sample, depth: number): boolean {
    const width = hi.t - lo.t
    const radius = chordError(curvature, width)
    // The relative solid lies in the convex hull of the two endpoint
    // Minkowski differences expanded by the sum of both chord errors.
    const hull: Convex = {
      radius,
      bound: extent + radius + Math.max(lo.offset.length(), hi.offset.length()),
      support(n) {
        const l = lo.support(n),
          r = hi.support(n)
        return l.dot(n) > r.dot(n) ? l : r
      },
    }
    if (!sweepConvex(hull, zero, forward, point, zero, 0)) return false
    if (depth >= 48 || --budget < 0)
      throw Error('Rotating sensor search did not converge. Increase physics substeps.')
    const t = (lo.t + hi.t) / 2
    const left = intermediate(a, nextA, t),
      right = intermediate(b, nextB, t)
    const mid = sample(t, left, right)
    if (sweepConvex(left, mid.offset, forward, right, zero, 0)) return true
    return search(lo, mid, depth + 1) || search(mid, hi, depth + 1)
  }
  const lo = sample(0, a.shape, b.shape),
    hi = sample(1, nextA.shape, nextB.shape)
  // Rotation cannot close a gap parallel to its own axis. Project the
  // other body's acceleration onto that axis before expanding the hull.
  for (const n of [axisA, axisB]) {
    if (!n.lengthSq()) continue
    const error =
      chordError(
        curvatureA * n.clone().cross(axisA).length() + curvatureB * n.clone().cross(axisB).length(),
        1,
      ) +
      128 * Number.EPSILON * (extent + start.length() + end.length())
    for (const d of [n, n.clone().negate()]) {
      if (lo.support(d).dot(d) < -error && hi.support(d).dot(d) < -error) return false
    }
  }
  return search(lo, hi, 0)
}
