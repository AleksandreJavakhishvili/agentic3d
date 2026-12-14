import { Vector3 } from 'three'
import type { Body } from './native.js'
import { sphereContact } from './sphere-contact.js'
import { boxPairGap } from './box-contact.js'
import { boxCylinderGap } from './cylinder-crossing.js'
import { spinMomentum } from './impulse.js'

// For torque-free principal rotation the midpoint integrator preserves
// the world spin. Its orientation path is the same arc as a driven body.
export function principalSpin(b: Body) {
  if (b.instance.assembly || b.moment?.lengthSq()) return false
  const spin = b.spin.clone().applyQuaternion(b.inverse)
  const momentum = spinMomentum(b, spin.clone())
  return spin.clone().cross(momentum).lengthSq() <= 1e-26 * spin.lengthSq() * momentum.lengthSq()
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

export function arcEntry(
  firstBody: Body,
  secondBody: Body,
  curvature: number,
  at: (body: Body, t: number) => Body,
) {
  // Put a sphere first, or a cylinder second for a mixed solid pair.
  const swap = !!secondBody.radius || (!firstBody.radius && firstBody.cylinder)
  const sample = (t: number) => {
    const a = at(swap ? secondBody : firstBody, t)
    const b = at(swap ? firstBody : secondBody, t)
    return { t, a, b, ...gapAt(a, b) }
  }
  type Sample = ReturnType<typeof sample>
  function separation({ a, b }: Sample, n: Vector3) {
    return a.position.clone().sub(b.position).dot(n) - reach(a, n) - reach(b, n)
  }
  const start = sample(0),
    end = sample(1)
  const margin = start.a.radius
    ? 1e-8
    : start.b.cylinder
      ? 1e-10 * Math.max(...start.a.instance.half.toArray(), ...start.b.instance.half.toArray())
      : 2e-8
  if (start.gap <= margin || end.gap <= margin) return
  // For any fixed direction the scalar chord error of each material
  // point is bounded by M h²/8. Endpoint supports bound all points,
  // including when the supporting feature changes during the arc.
  let remaining = 4096
  function first(left: Sample, right: Sample, depth: number): number | undefined {
    const width = right.t - left.t
    const error = (curvature * width * width) / 8 + 1e-13
    if (left.gap > error && separation(right, left.n) > error) return
    if (right.gap > error && separation(left, right.n) > error) return
    if (depth === 48) return right.gap <= margin / 2 ? right.t : undefined
    if (--remaining < 0)
      throw Error('Rotational crossing did not converge. Reduce dt or increase substeps.')
    const mid = sample((left.t + right.t) / 2)
    if (mid.gap > 0 && Math.min(separation(left, mid.n), separation(right, mid.n)) > error) return
    return first(left, mid, depth + 1) ?? first(mid, right, depth + 1)
  }
  return first(start, end, 0)
}
