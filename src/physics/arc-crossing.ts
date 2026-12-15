import { Vector3 } from 'three'
import type { Body } from './native.js'
import { cylinderGap, parallelLimit, rimError } from './cylinder-pair.js'
import { sphereContact } from './sphere-contact.js'
import { boxPairGap } from './box-contact.js'
import { boxCylinderGap } from './cylinder-crossing.js'
import { spinMomentum, torque, inverseInertiaBound } from './impulse.js'

// Bound derivatives of the native midpoint rotation over normalized
// time u. For R=exp([q]×), orthogonality in the exponential derivative
// gives ||R'|| ≤ |q'| and ||R''|| ≤ |q''| + |q'|².
export function rotationBounds(b: Body, h: number) {
  const angle = b.spin.length() * h
  if (!b.invMass) return { speed: angle, curvature: angle ** 2 }
  const spin = b.spin.clone().applyQuaternion(b.inverse)
  const momentum = spinMomentum(b, spin.clone())
  if (!b.moment && spin.cross(momentum).lengthSq() === 0) return { speed: angle, curvature: angle ** 2 }

  // Half kick gives w(u)=w0+u d and L(u)=L0+u k. The midpoint
  // orientation Q has rotation vector h u w(u)/2.
  const kick = b.moment ? (torque(b, b.moment).length() * h * h) / 2 : 0
  const k = ((b.moment?.length() ?? 0) * h) / 2
  const m = momentum.length() + k
  const q1 = angle / 2 + kick
  const q2 = kick + q1 * q1
  const inverse = inverseInertiaBound(b)
  // W=h Q I⁻¹ Qᵀ L. Differentiate both occurrences of Q.
  const w1 = h * inverse * (2 * q1 * m + k)
  const w2 = h * inverse * ((2 * q2 + 2 * q1 * q1) * m + 4 * q1 * k)
  // Final rotation vector is u W. Bound |W| from both the initial
  // spin and the momentum, picking the tighter upper bound.
  const speed = Math.min(angle + w1, h * inverse * m) + w1
  return { speed, curvature: speed * speed + 2 * w1 + w2 }
}

function reach(body: Body, n: Vector3) {
  if (body.radius) return body.radius
  const local = n.clone().applyQuaternion(body.inverse)
  const half = body.instance.half
  return body.cylinder
    ? Math.hypot(local.x, local.y) * Math.max(half.x, half.y) + Math.abs(local.z) * half.z
    : Math.abs(local.x) * half.x + Math.abs(local.y) * half.y + Math.abs(local.z) * half.z
}

function gapAt(a: Body, b: Body) {
  if (a.radius) {
    const { n, overlap } = sphereContact(a.position, a.radius, b, Infinity)!
    return { n, gap: -overlap }
  }
  return b.cylinder ? boxCylinderGap(a, b) : boxPairGap(a, b)
}

// Maximum endpoint displacement relative to the center. The chord
// between unit quaternions bounds half the motion of a unit vector.
function turn(a: Body, b: Body) {
  if (a.radius) return 0
  const q = a.orientation,
    r = b.orientation
  const sign = q.dot(r) < 0 ? -1 : 1
  return 2 * a.bound * Math.hypot(q.x - sign * r.x, q.y - sign * r.y, q.z - sign * r.z, q.w - sign * r.w)
}

export function arcEntry(
  firstBody: Body,
  secondBody: Body,
  curvature: number,
  at: (body: Body, t: number) => Body,
  axisSpeed: number,
  axisCurvature: number,
  entry = false,
) {
  // Put a sphere first, or a cylinder second for a mixed solid pair.
  const pair = firstBody.cylinder && secondBody.cylinder
  const swap = !!secondBody.radius || (!firstBody.radius && firstBody.cylinder && !pair)
  const sample = (t: number) => {
    const a = at(swap ? secondBody : firstBody, t)
    const b = at(swap ? firstBody : secondBody, t)
    const rims = pair ? cylinderGap(a, b) : undefined
    const { n, gap } = rims ?? gapAt(a, b)
    return { t, a, b, n, gap, rims }
  }
  function separation({ a, b, rims }: Sample, n: Vector3, round = false) {
    if (rims && !round) return a.position.clone().sub(b.position).dot(n) - rims.support(n)
    return a.position.clone().sub(b.position).dot(n) - reach(a, n) - reach(b, n)
  }
  const margin = (swap ? secondBody : firstBody).radius
    ? 1e-8
    : (swap ? firstBody : secondBody).cylinder && !pair
      ? 1e-10 * Math.max(...firstBody.instance.half.toArray(), ...secondBody.instance.half.toArray())
      : 2e-8
  return searchArc(sample, separation, curvature, margin, entry, axisSpeed, axisCurvature)
}

type Sample = {
  t: number
  a: Body
  b: Body
  n: Vector3
  gap: number
  rims?: ReturnType<typeof cylinderGap>
}

// Both rigid pairs and individual mesh triangles supply a separating
// direction at each pose and a support gap along any fixed direction.
export function searchArc(
  sample: (t: number) => Sample,
  separation: (pose: Sample, n: Vector3, round?: boolean) => number,
  curvature: number,
  margin: number,
  entry = false,
  axisSpeed = 0,
  axisCurvature = 0,
) {
  const start = sample(0),
    end = sample(1)
  const pair = !!start.rims
  if (start.gap <= margin || (!entry && end.gap <= margin)) return
  // For any fixed direction the scalar chord error of each material
  // point is bounded by M h²/8. Endpoint supports bound all points,
  // including when the supporting feature changes during the arc.
  let remaining = 4096
  function first(left: Sample, right: Sample, depth: number): number | undefined {
    const width = right.t - left.t
    let error = (curvature * width * width) / 8 + 1e-13
    if (left.rims && right.rims) {
      // The round cylinders enclose both prisms even when the common
      // perpendicular flips. Allow for snapping the first axis onto
      // the second in the nearly parallel manifold.
      const outer = error + 2 * parallelLimit * left.a.bound
      for (const n of [left.n, right.n])
        if (separation(left, n, true) > outer && separation(right, n, true) > outer) return
      error += rimError(
        left.rims.cross,
        right.rims.cross,
        width,
        axisSpeed,
        axisCurvature,
        left.a.bound + left.b.bound,
      )
    }
    if (left.gap > error && separation(right, left.n) > error) return
    if (right.gap > error && separation(left, right.n) > error) return
    // For co-rotating faces interpolate the separating direction too.
    // The dot product of two chords differs from its linear interpolant
    // by -u(1-u) Δn·Δp. Bound Δp for every pair of material points.
    const gap = Math.min(left.gap, right.gap)
    if (!pair && gap > error) {
      const travel =
        left.a.position
          .clone()
          .sub(left.b.position)
          .sub(right.a.position)
          .add(right.b.position)
          .length() +
        turn(left.a, right.a) +
        turn(left.b, right.b)
      if (gap > error + (left.n.distanceTo(right.n) * travel) / 4) return
    }
    if (depth === 48) return right.gap <= margin / 2 ? right.t : undefined
    if (--remaining < 0)
      throw Error('Rotational crossing did not converge. Reduce dt or increase substeps.')
    const mid = sample((left.t + right.t) / 2)
    if (mid.gap > 0 && Math.min(separation(left, mid.n), separation(right, mid.n)) > error) return
    return first(left, mid, depth + 1) ?? first(mid, right, depth + 1)
  }
  return first(start, end, 0)
}
