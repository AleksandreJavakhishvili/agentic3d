import { Vector3, type Quaternion } from 'three'
import type { PhysicsInput } from '../physics.js'
export type Solid = {
  instance: { half: Vector3; config: Pick<PhysicsInput['instances'][number]['config'], 'shape'> }
  position: Vector3
  orientation: Quaternion
  inverse: Quaternion
  radius: number
}
type Contact = { n: Vector3; overlap: number }

// In cylinder space, the side and cap distances are negative inside the solid.
// Replace n with the outward unit normal while returning signed distance.
export function cylinderDistance(n: Vector3, r: number, halfHeight: number) {
  const radial = Math.hypot(n.x, n.y)
  const side = radial - r
  const cap = Math.abs(n.z) - halfHeight
  const rim = side > 0 && cap > 0
  const distance = rim ? Math.hypot(side, cap) : Math.max(side, cap)

  // Outside both limits the closest point is on the rim. Otherwise use
  // the nearest surface, including for a center embedded in the solid.
  const sign = n.z < 0 ? -1 : 1
  if (!rim && cap >= side) {
    n.set(0, 0, sign)
  } else {
    if (radial > 0) n.set(n.x / radial, n.y / radial, 0)
    else n.set(1, 0, 0)
    if (rim)
      n.multiplyScalar(side)
        .setZ(sign * cap)
        .divideScalar(distance)
  }
  return distance
}

// Always orient the normal from B toward the dynamic sphere A.
export function sphereContact(
  position: Vector3,
  radius: number,
  b: Solid,
  margin = 1e-8,
): Contact | undefined {
  const n = position.clone().sub(b.position)
  if (b.radius) {
    const r = radius + b.radius
    if (n.lengthSq() > (r + margin) ** 2) return
    const d = n.length()
    return { n: d > 1e-12 ? n.divideScalar(d) : n.set(1, 0, 0), overlap: r - d }
  }
  const h = b.instance.half
  n.applyQuaternion(b.inverse)
  if (b.instance.config.shape === 'cylinder') {
    const distance = cylinderDistance(n, Math.max(h.x, h.y), h.z)
    if (distance > radius + margin) return
    return { n: n.applyQuaternion(b.orientation), overlap: radius - distance }
  }
  const nearest = n.clone().clamp(h.clone().negate(), h)
  n.sub(nearest)
  if (n.lengthSq() > (radius + margin) ** 2) return
  const d = n.length()
  if (d > 1e-12) return { n: n.divideScalar(d).applyQuaternion(b.orientation), overlap: radius - d }
  // A center inside a box must leave through its closest face.
  let axis = 0,
    gap = Infinity
  for (let i = 0; i < 3; i++) {
    const distance = h.getComponent(i) - Math.abs(nearest.getComponent(i))
    if (distance < gap) {
      axis = i
      gap = distance
    }
  }
  n.set(0, 0, 0).setComponent(axis, nearest.getComponent(axis) < 0 ? -1 : 1)
  return { n: n.applyQuaternion(b.orientation), overlap: radius + gap }
}

export const strandTolerance = 1e-8

// Signed distance to a convex solid minus the linearly varying radius
// is convex along the link. Its derivative brackets the deepest point,
// including interior hits where both endpoint spheres miss.
export function taperedContact(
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
