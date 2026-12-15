import { Vector3 } from 'three'
import type { Body } from './native.js'
import { axesOf } from './contact.js'
import { obliqueGap } from './crossing-path.js'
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
