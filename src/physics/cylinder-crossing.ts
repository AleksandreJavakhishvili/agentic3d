import { Vector3 } from 'three'
import type { Body } from './native.js'
import { skewCylinderEntry, skewDirection } from './cylinder-pair.js'
import { cylinderDistance } from './sphere-contact.js'

// The cylinder is centered on the local Z axis. A ball rounds the rim,
// a parallel cylinder adds its radius and half-height, and a box expands
// the base by a rectangle and extends the axial interval.
export function cylinderEntry(
  p: Vector3,
  v: Vector3,
  a: Vector3,
  radius: number,
  halfHeight: number,
  rounding = 0,
  xExtent = 0,
  yExtent = 0,
) {
  const normal = new Vector3()
  function distance(t: number) {
    normal
      .copy(p)
      .addScaledVector(v, t)
      .addScaledVector(a, t * t)
    if (xExtent) normal.x -= Math.max(-xExtent, Math.min(xExtent, normal.x))
    if (yExtent) normal.y -= Math.max(-yExtent, Math.min(yExtent, normal.y))
    return cylinderDistance(normal, radius, halfHeight) - rounding
  }
  const margin = rounding ? 1e-8 : 2e-8
  if (distance(1) <= margin) return
  let gap = distance(0)
  if (gap <= margin || gap > v.length() + a.length()) return
  let t = 0
  // The tangent plane at the nearest surface separates the entire solid.
  // Solve for the first time the path can reach that plane. Refresh it at
  // each new point, including when the nearest feature changes.
  for (let i = 0; i < 96; i++) {
    const curvature = normal.dot(a)
    const closing = -normal.dot(v) - 2 * t * curvature
    if (closing <= 0 && curvature >= 0) return
    const disc = closing * closing - 4 * curvature * gap
    if (disc < 0) return
    const speed = Math.sqrt(disc)
    const advance = closing >= 0 ? (2 * gap) / (closing + speed) : (closing - speed) / (2 * curvature)
    if (t + advance >= 1) return
    if (!(advance > 0 && t + advance > t)) break
    t += advance
    gap = distance(t)
    if (gap <= 1e-14) return t
  }
  if (t > 0 && gap < margin / 2) return t
  throw Error('Cylinder crossing did not converge. Reduce dt or increase substeps.')
}

function axis(body: Body) {
  return new Vector3(0, 0, 1).applyQuaternion(body.orientation)
}

export function changesOrientation(body: Body) {
  if (body.instance.assembly) return !!(body.spin.lengthSq() || body.moment?.lengthSq())
  if (body.radius) return false
  if (body.moment?.lengthSq()) return true
  if (!body.spin.lengthSq()) return false
  // Axial spin preserves a circular cylinder's support in every direction.
  return !body.cylinder || axis(body).cross(body.spin).lengthSq() > 1e-26 * body.spin.lengthSq()
}

export function cylinderCrossing(cylinder: Body, other: Body, p: Vector3, v: Vector3, a: Vector3) {
  const half = cylinder.instance.half
  let radius = Math.max(half.x, half.y),
    height = half.z
  if (!other.radius) {
    const h = other.instance.half
    if (other.cylinder) {
      const u = skewDirection(axis(cylinder), axis(other))
      if (u) return skewCylinderEntry(cylinder, other, p, v, a, u)
      radius += Math.max(h.x, h.y)
      height += h.z
    } else {
      const localAxis = axis(cylinder).applyQuaternion(other.inverse)
      // Express the path in box coordinates, putting the axial component last.
      const index = [0, 1, 2].find(
        (i) =>
          Math.hypot(localAxis.getComponent((i + 1) % 3), localAxis.getComponent((i + 2) % 3)) <= 1e-13,
      )
      if (index === undefined) return
      const permute = (q: Vector3) =>
        new Vector3(
          q.getComponent((index + 1) % 3),
          q.getComponent((index + 2) % 3),
          q.getComponent(index),
        )
      const align = (q: Vector3) => permute(q.applyQuaternion(other.inverse))
      const size = permute(h)
      return cylinderEntry(align(p), align(v), align(a), radius, height + size.z, 0, size.x, size.y)
    }
  }
  return cylinderEntry(
    p.applyQuaternion(cylinder.inverse),
    v.applyQuaternion(cylinder.inverse),
    a.applyQuaternion(cylinder.inverse),
    radius,
    height,
    other.radius,
  )
}
