import { Vector3 } from 'three'
import type { Body } from './native.js'
import { skewCylinderEntry, skewDirection } from './cylinder-pair.js'
import { axesOf } from './contact.js'
import { cylinderEntry, obliqueCylinder, obliqueGap } from './crossing-path.js'
export { cylinderEntry } from './crossing-path.js'

function boxEdges(cylinder: Body, box: Body) {
  return axesOf(cylinder.inverse.clone().multiply(box.orientation)).map((e, i) =>
    e.multiplyScalar(box.instance.half.getComponent(i)),
  )
}

export function boxCylinderGap(box: Body, cylinder: Body) {
  const point = box.position.clone().sub(cylinder.position).applyQuaternion(cylinder.inverse)
  const { gap, n } = obliqueGap(point, cylinder.instance.half, boxEdges(cylinder, box))
  return { gap, n: n.applyQuaternion(cylinder.orientation) }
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

export function cylinderCrossing(
  cylinder: Body,
  other: Body,
  p: Vector3,
  v: Vector3,
  a: Vector3,
  entry = false,
) {
  const half = cylinder.instance.half
  let radius = Math.max(half.x, half.y),
    height = half.z
  if (!other.radius) {
    const h = other.instance.half
    if (other.cylinder) {
      const u = skewDirection(axis(cylinder), axis(other))
      if (u) return skewCylinderEntry(cylinder, other, p, v, a, u, entry)
      radius += Math.max(h.x, h.y)
      height += h.z
    } else {
      const localAxis = axis(cylinder).applyQuaternion(other.inverse)
      // Express the path in box coordinates, putting the axial component last.
      const index = [0, 1, 2].find(
        (i) =>
          Math.hypot(localAxis.getComponent((i + 1) % 3), localAxis.getComponent((i + 2) % 3)) <= 1e-13,
      )
      if (index === undefined) {
        if (!v.lengthSq() && !a.lengthSq()) return
        const inv = cylinder.inverse
        return obliqueCylinder(
          p.applyQuaternion(inv),
          v.applyQuaternion(inv),
          a.applyQuaternion(inv),
          half,
          boxEdges(cylinder, other),
          entry,
        )
      }
      const permute = (q: Vector3) =>
        new Vector3(
          q.getComponent((index + 1) % 3),
          q.getComponent((index + 2) % 3),
          q.getComponent(index),
        )
      const align = (q: Vector3) => permute(q.applyQuaternion(other.inverse))
      const size = permute(h)
      return cylinderEntry(
        align(p),
        align(v),
        align(a),
        radius,
        height + size.z,
        0,
        size.x,
        size.y,
        entry,
      )
    }
  }
  return cylinderEntry(
    p.applyQuaternion(cylinder.inverse),
    v.applyQuaternion(cylinder.inverse),
    a.applyQuaternion(cylinder.inverse),
    radius,
    height,
    other.radius,
    0,
    0,
    entry,
  )
}
