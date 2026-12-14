import { Vector3 } from 'three'
import { prismSupport, axesOf, clip, corners, spread, type Shape, type Manifold } from './contact.js'

const sides = 128
const step = (2 * Math.PI) / sides
const ring = Array.from(
  { length: sides },
  (_, i) => new Vector3(Math.cos(i * step), Math.sin(i * step), 0),
)
const z = new Vector3(0, 0, 1)

// Find the closest XY point on the boundary of the projected, height-clipped box.
// When the projection contains the origin, any azimuth works. Otherwise placing
// a prism vertex here preserves even grazing intersections with the round cylinder.
function radialDirection(center: Vector3, edges: Vector3[], height: number) {
  const down = z.clone().negate()
  const nearest = new Vector3()
  let best = Infinity
  for (let i = 0; i < 3; i++) {
    const u = edges[(i + 1) % 3],
      v = edges[(i + 2) % 3]
    for (const sign of [-1, 1]) {
      const c = center.clone().addScaledVector(edges[i], sign)
      const face = corners(c, u, v)
      const poly = clip(clip(face, z, height), down, height)
      for (let j = 0; j < poly.length; j++) {
        const p = poly[j],
          q = poly[(j + 1) % poly.length]
        const dx = q.x - p.x,
          dy = q.y - p.y
        const len2 = dx * dx + dy * dy
        const t = len2 ? Math.max(0, Math.min(1, -(p.x * dx + p.y * dy) / len2)) : 0
        const x = p.x + dx * t,
          y = p.y + dy * t
        if (x * x + y * y < best) {
          best = x * x + y * y
          nearest.set(x, y, 0)
        }
      }
    }
  }
  return Math.atan2(nearest.y, nearest.x)
}

// When the entire cylinder projects inside one box face, its support
// feature against that plane is exact. This avoids prism work for wheels
// rolling on a floor and discs resting on a table.
function faceContact(box: Shape, cylinder: Shape, r: number, h: number): Manifold | null | undefined {
  const axes = axesOf(box.orientation)
  const z = new Vector3(0, 0, 1).applyQuaternion(cylinder.orientation)
  const d = box.position.clone().sub(cylinder.position)
  const half = box.instance.half
  let face = -1,
    depth = Infinity
  for (let i = 0; i < 3; i++) {
    const dot = Math.abs(z.dot(axes[i]))
    const extent = dot * h + r * axes[i].clone().cross(z).length()
    const center = Math.abs(d.dot(axes[i]))
    const gap = half.getComponent(i) - center
    if (gap + extent < -1e-8) return null
    if (gap < extent) {
      if (face !== -1 || gap > 0) return
      face = i
      depth = gap + extent
    }
  }
  if (face < 0) return
  const n = axes[face]
  if (d.dot(n) < 0) n.negate()
  const axial = z.dot(n)
  const radial = n.clone().addScaledVector(z, -axial)
  const origin = cylinder.position.clone()
  let points: Vector3[]
  if (radial.length() * r < 1e-8) {
    origin.addScaledVector(z, axial < 0 ? -h : h)
    const u = axes[(face + 1) % 3],
      v = axes[(face + 2) % 3]
    points = [u, v].flatMap((axis) => [-r, r].map((k) => origin.clone().addScaledVector(axis, k)))
  } else {
    origin.addScaledVector(radial.normalize(), r)
    points =
      Math.abs(axial) * h < 1e-8
        ? [origin.clone().addScaledVector(z, h), origin.addScaledVector(z, -h)]
        : [origin.addScaledVector(z, axial < 0 ? -h : h)]
  }
  return { n, overlap: Math.max(0, depth), points }
}

/**
 * Discrete SAT in B's frame. Assumes unit quaternions and positive half-extents.
 * The inscribed prism has exact cap planes. Its footprint and penetration depth
 * can fall short by at most r*(1-cos(pi/128)) (~0.0302% of r). Facet normals
 * can change discontinuously, especially at rim and minimum-depth ties.
 * Points lie on B at the pose where translating A by n*overlap separates them.
 */
export function boxCylinder(a: Shape, b: Shape): Manifold | undefined {
  const half = b.instance.half
  const r = Math.max(half.x, half.y),
    h = half.z
  const face = faceContact(a, b, r, h)
  if (face !== undefined) return face ?? undefined
  const inv = b.orientation.clone().invert()
  const center = a.position.clone().sub(b.position).applyQuaternion(inv)
  const rotation = inv.multiply(a.orientation)
  const axes = axesOf(rotation)
  const sizes = a.instance.half.toArray()
  const edges = axes.map((axis, i) => axis.clone().multiplyScalar(sizes[i]))
  const eps = 1e-10 * Math.max(r, h, ...sizes)
  const n = new Vector3()
  let depth = Infinity
  let phase = 0

  function test(axis: Vector3) {
    const length = axis.length()
    if (length < 1e-13) return true
    const angle = Math.atan2(axis.y, axis.x) - phase
    const support = r * Math.hypot(axis.x, axis.y) * Math.cos(angle - step * Math.round(angle / step))
    const d = center.dot(axis)
    const separationDepth =
      (support +
        h * Math.abs(axis.z) +
        Math.abs(edges[0].dot(axis)) +
        Math.abs(edges[1].dot(axis)) +
        Math.abs(edges[2].dot(axis)) -
        Math.abs(d)) /
      length
    if (separationDepth < -eps) return false
    if (separationDepth < depth - eps) {
      depth = separationDepth
      n.copy(axis).multiplyScalar((d < 0 ? -1 : 1) / length)
    }
    return true
  }

  if (!test(z)) return
  phase = radialDirection(center, edges, h)
  const cross = new Vector3()
  for (const axis of axes) {
    if (!test(axis) || !test(cross.crossVectors(axis, z))) return
  }
  // Opposite faces and parallel rim edges give identical unsigned SAT axes.
  const c = Math.cos(phase),
    s = Math.sin(phase)
  const rim = ring.map((p) => new Vector3(c * p.x - s * p.y, s * p.x + c * p.y, 0))
  const normal = new Vector3(),
    tangent = new Vector3()
  for (let i = 0; i < sides / 2; i++) {
    normal.addVectors(rim[i], rim[i + 1])
    if (!test(normal)) return
    tangent.crossVectors(z, normal)
    for (const axis of axes) if (!test(cross.crossVectors(axis, tangent))) return
  }

  // Intersect B's supporting cap, facet, edge or vertex with the translated
  // box. This also handles a cap entirely inside the footprint of a large box.
  let poly = prismSupport(rim, z, r, h, n, eps)
  const moved = center.clone().addScaledVector(n, depth)
  for (let i = 0; i < 3; i++) {
    const offset = moved.dot(axes[i])
    poly = clip(poly, axes[i], sizes[i] + offset + 4 * eps)
    poly = clip(poly, axes[i].clone().negate(), sizes[i] - offset + 4 * eps)
  }
  const points = spread(poly, 16 * eps).map((p) => p.applyQuaternion(b.orientation).add(b.position))
  if (!points.length) return
  return { n: n.applyQuaternion(b.orientation), overlap: Math.max(0, depth), points }
}
