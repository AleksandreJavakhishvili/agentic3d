import { Vector3 } from 'three'
import type { Body } from './native.js'
import { skewCylinderEntry, skewDirection } from './cylinder-pair.js'
import { axesOf, corners } from './contact.js'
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
  entry = false,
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
  return advancePlanes(v, a, normal, distance, rounding ? 1e-8 : 2e-8, entry)
}

// Each query supplies a unit separating direction and the distance
// between support planes. A positive gap bounds the next advance.
function advancePlanes(
  v: Vector3,
  a: Vector3,
  normal: Vector3,
  distance: (t: number) => number,
  margin: number,
  entry: boolean,
) {
  if (!entry && distance(1) <= margin) return
  let gap = distance(0)
  if (gap <= margin || gap > v.length() + a.length()) return
  let t = 0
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

// Clip the box to the cylinder cap slab and consider its XY projection.
// A separating radial line can touch a projected edge or a vertex.
// Interior edges come from box edges or face/cap intersections. Vertices
// come from box corners or edge/cap intersections. Lift each candidate
// back to a 3D support plane and check both full shapes before advancing.
function obliquePlanes(cylinder: Body, box: Body, normal: Vector3) {
  const half = cylinder.instance.half
  const r = Math.max(half.x, half.y),
    h = half.z
  const edges = axesOf(cylinder.inverse.clone().multiply(box.orientation)).map((e, i) =>
    e.multiplyScalar(box.instance.half.getComponent(i)),
  )
  const center = new Vector3(),
    candidate = new Vector3()
  const fixed = [new Vector3(0, 0, 1)]
  const zero = new Vector3()
  const caps = [-h, h]
  const groups = edges.map((e, i) => {
    fixed.push(e, new Vector3(-e.y, e.x, 0))
    return { e, midpoints: corners(zero, edges[(i + 1) % 3], edges[(i + 2) % 3]) }
  })
  let gap: number
  function test(n: Vector3) {
    const length = n.length()
    if (!length) return
    const d = center.dot(n)
    const reach =
      r * Math.hypot(n.x, n.y) +
      h * Math.abs(n.z) +
      Math.abs(edges[0].dot(n)) +
      Math.abs(edges[1].dot(n)) +
      Math.abs(edges[2].dot(n))
    const separation = (Math.abs(d) - reach) / length
    if (separation > gap) {
      gap = separation
      normal.copy(n).multiplyScalar((d < 0 ? -1 : 1) / length)
    }
  }
  return (point: Vector3) => {
    center.copy(point)
    gap = -Infinity
    for (const n of fixed) test(n)
    for (const { e, midpoints } of groups) {
      for (const m of midpoints) {
        const x = center.x + m.x,
          y = center.y + m.y,
          z = center.z + m.z
        if (e === edges[0]) {
          // One group of four parallel edges supplies all eight corners.
          test(candidate.set(x + e.x, y + e.y, 0))
          test(candidate.set(x - e.x, y - e.y, 0))
        }
        if (!e.z) continue
        for (const cap of caps) {
          // Keep the whole edge line. At a cap transition rounding can
          // put the intersection just outside the segment. Each candidate
          // still has to separate both complete solids. Scale the radial
          // vector by e.z to avoid division near a horizontal edge.
          const u = x * e.z + (cap - z) * e.x,
            w = y * e.z + (cap - z) * e.y
          test(candidate.set(u * e.z, w * e.z, -u * e.x - w * e.y))
        }
      }
    }
    return gap
  }
}

export function boxCylinderGap(box: Body, cylinder: Body) {
  const n = new Vector3()
  const point = box.position.clone().sub(cylinder.position).applyQuaternion(cylinder.inverse)
  const gap = obliquePlanes(cylinder, box, n)(point)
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
        const normal = new Vector3(),
          point = new Vector3()
        const planes = obliquePlanes(cylinder, other, normal)
        p.applyQuaternion(inv)
        v.applyQuaternion(inv)
        a.applyQuaternion(inv)
        return advancePlanes(
          v,
          a,
          normal,
          (t) =>
            planes(
              point
                .copy(p)
                .addScaledVector(v, t)
                .addScaledVector(a, t * t),
            ),
          1e-8,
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
