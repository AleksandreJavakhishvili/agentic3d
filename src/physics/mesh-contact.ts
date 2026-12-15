import { sphereEntry } from './sphere-entry.js'
import { Triangle, Vector3 } from 'three'
import { indexedSurface, split, type Tree } from '../triangle-tree.js'
import { clip, spread, type Manifold } from './contact.js'
import type { Body } from './native.js'

const trees = new WeakMap<object, Tree>()
const eps = 1e-8
const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]
// Opposite sides share a separating axis. The inscribed prism has a
// vertex along local X and side normals halfway between adjacent vertices.
const step = Math.PI / 32
const rim = Array.from({ length: 32 }, (_, i) => {
  const a = (i + 0.5) * step
  return new Vector3(Math.cos(a), Math.sin(a), 0)
})
const sides = [axes[2], ...rim]
const edges = [axes[2], ...rim.map((v) => new Vector3(-v.y, v.x, 0))]

function polyContact(points: Vector3[], body: Body): Manifold | undefined {
  const half = body.instance.half
  const r = Math.max(half.x, half.y)
  function extent(n: Vector3) {
    if (!body.cylinder) return Math.abs(n.x) * half.x + Math.abs(n.y) * half.y + Math.abs(n.z) * half.z
    const a = Math.atan2(n.y, n.x)
    return Math.abs(n.z) * half.z + Math.hypot(n.x, n.y) * r * Math.cos(a - step * Math.round(a / step))
  }
  let overlap = Infinity
  const normal = new Vector3()
  // The primitive is centered at the origin. Choose the shorter of
  // the two translations out of the triangle's projected interval.
  function test(n: Vector3) {
    const h = extent(n)
    const x = points[0].dot(n),
      y = points[1].dot(n),
      z = points[2].dot(n)
    const pos = h + Math.max(x, y, z),
      neg = h - Math.min(x, y, z)
    const d = Math.min(pos, neg)
    if (d < -eps) return false
    if (d < overlap - eps) {
      normal.copy(n).multiplyScalar(pos <= neg ? 1 : -1)
      overlap = d
    }
    return true
  }
  if (!test(Triangle.getNormal(points[0], points[1], points[2], new Vector3()))) return
  const planes = body.cylinder ? sides : axes
  for (const n of planes) if (!test(n)) return
  const cross = new Vector3()
  for (let i = 0; i < 3; i++) {
    const edge = points[i]
      .clone()
      .sub(points[(i + 1) % 3])
      .normalize()
    for (const axis of body.cylinder ? edges : axes) {
      cross.crossVectors(edge, axis)
      if (cross.lengthSq() > 1e-24 && !test(cross.normalize())) return
    }
  }
  let poly = points
  for (const n of planes) {
    const h = extent(n)
    poly = clip(clip(poly, n, h, eps), n.clone().negate(), h, eps)
    if (!poly.length) return
  }
  const deepest = Math.max(...poly.map((p) => p.dot(normal)))
  const patch = poly.filter((p) => p.dot(normal) >= deepest - eps)
  return {
    n: normal.applyQuaternion(body.orientation),
    overlap,
    points: patch.map((p) => p.applyQuaternion(body.orientation).add(body.position)),
  }
}

function contactTree(fixed: Body) {
  const mesh = fixed.instance.contactMesh!
  let tree = trees.get(mesh)
  if (!tree) {
    tree = indexedSurface(mesh)
    trees.set(mesh, tree)
  }
  return tree
}

// A fixed two-sided surface. Query in its scaled local frame and report
// normals from the stationary mesh toward the moving primitive.
export function meshContact(body: Body, fixed: Body): Manifold | undefined {
  const tree = contactTree(fixed)
  const center = body.position.clone().sub(fixed.position).applyQuaternion(fixed.inverse)
  const rotation = body.inverse.clone().multiply(fixed.orientation)
  const local = (v: Vector3) => v.clone().sub(center).applyQuaternion(rotation)
  const closest = new Vector3()
  let best: Manifold | undefined
  function visit(node: Tree) {
    if (node.bounds.distanceToPoint(center) > body.bound + eps) return
    if (node.faces.length > 6) {
      const [a, b] = split(node)
      visit(a)
      visit(b)
      return
    }
    for (const { triangle } of node.faces) {
      triangle.closestPointToPoint(center, closest)
      const distance = center.distanceTo(closest)
      if (distance > body.bound + eps) continue
      if (body.radius) {
        const overlap = body.radius - distance
        if (best && best.overlap >= overlap) continue
        const n =
          distance > 1e-12
            ? center.clone().sub(closest).divideScalar(distance)
            : triangle.getNormal(new Vector3())
        n.applyQuaternion(fixed.orientation)
        if (distance <= 1e-12 && n.dot(body.velocity) > 0) n.negate()
        best = { n, overlap, points: [body.position.clone().addScaledVector(n, -body.radius)] }
      } else {
        const hit = polyContact([local(triangle.a), local(triangle.b), local(triangle.c)], body)
        if (!hit) continue
        if (!best || hit.overlap > best.overlap + eps) best = hit
        else if (Math.abs(hit.overlap - best.overlap) <= eps && hit.n.dot(best.n) > 1 - 1e-10)
          best.points.push(...hit.points)
      }
    }
  }
  visit(tree)
  if (best && best.points.length > 1) best.points = spread(best.points, eps)
  return best
}

// The distance to the supporting plane, each line and each vertex is
// the length of a quadratic vector. At first touch one of these roots
// must also lie on the finite triangle. Reject extensions by measuring
// to the closest point on the actual surface at the candidate time.
export function meshSphereEntry(fixed: Body, ball: Body, velocity: Vector3, acceleration: Vector3) {
  if (!velocity.lengthSq() && !acceleration.lengthSq()) return
  const r = ball.radius
  const p = ball.position.clone().sub(fixed.position).applyQuaternion(fixed.inverse)
  const v = velocity.clone().applyQuaternion(fixed.inverse)
  const a = acceleration.clone().applyQuaternion(fixed.inverse)
  const end = p.clone().add(v).add(a)
  const reach = r + eps + v.length() + a.length()
  const point = new Vector3(),
    closest = new Vector3()
  let first = 1
  const touching = (face: Triangle, q: Vector3) =>
    face.closestPointToPoint(q, closest).distanceToSquared(q) <= (r + eps) ** 2
  function visit(node: Tree): boolean {
    if (node.bounds.distanceToPoint(p) > reach) return false
    if (node.faces.length > 6) {
      const [left, right] = split(node)
      return visit(left) || visit(right)
    }
    for (const { triangle } of node.faces) {
      // Existing contacts at either endpoint stay on the discrete path.
      if (touching(triangle, p)) return true
      if (closest.distanceTo(p) > reach) continue
      if (touching(triangle, end)) return true
      function candidate(offset: Vector3, speed: Vector3, curve: Vector3) {
        const t = sphereEntry(offset, speed, curve, r, 0, first)
        if (t === undefined || t <= 0 || t >= first) return
        point
          .copy(p)
          .addScaledVector(v, t)
          .addScaledVector(a, t * t)
        if (touching(triangle, point)) first = t
      }
      const n = triangle.getNormal(new Vector3())
      const project = (q: Vector3) => n.clone().multiplyScalar(q.dot(n))
      candidate(project(p.clone().sub(triangle.a)), project(v), project(a))
      const vertices = [triangle.a, triangle.b, triangle.c]
      for (let i = 0; i < 3; i++) {
        const offset = p.clone().sub(vertices[i])
        candidate(offset, v, a)
        const edge = vertices[(i + 1) % 3].clone().sub(vertices[i]).normalize()
        candidate(
          offset.projectOnPlane(edge),
          v.clone().projectOnPlane(edge),
          a.clone().projectOnPlane(edge),
        )
      }
    }
    return false
  }
  if (!visit(contactTree(fixed)) && first < 1) return first
}
