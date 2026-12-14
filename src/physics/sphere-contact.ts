import { Vector3, type Quaternion } from 'three'
import type { PhysicsInput } from '../physics.js'
export type Solid = {
  instance: PhysicsInput['instances'][number]
  position: Vector3
  orientation: Quaternion
  inverse: Quaternion
  radius: number
}
type Contact = { n: Vector3; overlap: number }

// In cylinder space, the side and cap distances are negative inside the solid.
function cylinderContact(
  n: Vector3,
  radius: number,
  cylinder: Solid,
  margin: number,
): Contact | undefined {
  const h = cylinder.instance.half
  const radial = Math.hypot(n.x, n.y)
  const side = radial - Math.max(h.x, h.y)
  const cap = Math.abs(n.z) - h.z
  const rim = side > 0 && cap > 0
  const distance = rim ? Math.hypot(side, cap) : Math.max(side, cap)
  if (distance > radius + margin) return

  // Outside both limits the closest point is on the rim. Otherwise use
  // the nearest surface, including for a center embedded in the solid.
  const sign = n.z < 0 ? -1 : 1
  if (!rim && cap >= side) {
    n.set(0, 0, sign)
  } else {
    if (radial > 1e-12) n.set(n.x / radial, n.y / radial, 0)
    else n.set(1, 0, 0)
    if (rim)
      n.multiplyScalar(side)
        .setZ(sign * cap)
        .divideScalar(distance)
  }
  return { n: n.applyQuaternion(cylinder.orientation), overlap: radius - distance }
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
  if (b.instance.config.shape === 'cylinder') return cylinderContact(n, radius, b, margin)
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
