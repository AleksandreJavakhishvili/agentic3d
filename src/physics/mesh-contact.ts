import type { ContactBody } from './pair-contact.js'
import { terrainNearby } from './terrain.js'
import { searchArc } from './arc-crossing.js'
import { sphereEntry } from './sphere-entry.js'
import { Triangle, Vector3 } from 'three'
import { indexedSurface, split, type Tree } from '../triangle-tree.js'
import { clip, spread, sweptAxes, type Manifold } from './contact.js'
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

function extent(body: ContactBody, n: Vector3) {
  const half = body.instance.half
  const r = Math.max(half.x, half.y)
  if (!body.cylinder) return Math.abs(n.x) * half.x + Math.abs(n.y) * half.y + Math.abs(n.z) * half.z
  const a = Math.atan2(n.y, n.x)
  return Math.abs(n.z) * half.z + Math.hypot(n.x, n.y) * r * Math.cos(a - step * Math.round(a / step))
}

// Project both shapes on the same axes for clipping and continuous motion.
// The interval is the allowable displacement of the primitive center.
function polyAxes(
  points: Vector3[],
  body: ContactBody,
  visit: (n: Vector3, lo: number, hi: number) => boolean,
) {
  function test(n: Vector3) {
    const h = extent(body, n)
    const x = points[0].dot(n),
      y = points[1].dot(n),
      z = points[2].dot(n)
    return visit(n, Math.min(x, y, z) - h, Math.max(x, y, z) + h)
  }
  if (!test(Triangle.getNormal(points[0], points[1], points[2], new Vector3()))) return false
  const planes = body.cylinder ? sides : axes
  for (const n of planes) if (!test(n)) return false
  const cross = new Vector3()
  for (let i = 0; i < 3; i++) {
    const edge = points[i]
      .clone()
      .sub(points[(i + 1) % 3])
      .normalize()
    for (const axis of body.cylinder ? edges : axes) {
      cross.crossVectors(edge, axis)
      if (cross.lengthSq() > 1e-24 && !test(cross.normalize())) return false
    }
  }
  return true
}

function polyContact(points: Vector3[], body: ContactBody): Manifold | undefined {
  let overlap = Infinity
  const normal = new Vector3()
  const intersects = polyAxes(points, body, (n, lo, hi) => {
    const d = Math.min(hi, -lo)
    if (d < -eps) return false
    if (d < overlap - eps) {
      normal.copy(n).multiplyScalar(hi <= -lo ? 1 : -1)
      overlap = d
    }
    return true
  })
  if (!intersects) return
  const planes = body.cylinder ? sides : axes
  let poly = points
  for (const n of planes) {
    const h = extent(body, n)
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

function contactTree(mesh: ContactBody) {
  const geometry = mesh.instance.contactMesh!
  let tree = trees.get(geometry)
  if (!tree) {
    tree = indexedSurface(geometry)
    trees.set(geometry, tree)
  }
  return tree
}

// Keep traversal in mesh space. Push the right child first so equivalent
// contacts retain the same deterministic order across all three queries.
function* nearby(mesh: ContactBody, center: Vector3, reach: number, closest: Vector3) {
  const geometry = mesh.instance.contactMesh!
  if (geometry.grid) return yield* terrainNearby(geometry, geometry.grid, center, reach, closest)
  const pending = [contactTree(mesh)]
  while (pending.length) {
    const node = pending.pop()!
    if (node.bounds.distanceToPoint(center) > reach) continue
    if (node.faces.length > 6) {
      const [left, right] = split(node)
      pending.push(right, left)
      continue
    }
    for (const { triangle } of node.faces) {
      triangle.closestPointToPoint(center, closest)
      if (closest.distanceToSquared(center) <= reach * reach) yield triangle
    }
  }
}

// A two-sided surface. Query in its scaled local frame and report
// normals from the mesh toward the moving primitive.
export function meshContact(body: ContactBody, mesh: ContactBody): Manifold | undefined {
  const center = body.position.clone().sub(mesh.position).applyQuaternion(mesh.inverse)
  const rotation = body.inverse.clone().multiply(mesh.orientation)
  const local = (v: Vector3) => v.clone().sub(center).applyQuaternion(rotation)
  const closest = new Vector3()
  let best: Manifold | undefined
  for (const triangle of nearby(mesh, center, body.bound + eps, closest)) {
    const distance = center.distanceTo(closest)
    if (body.radius) {
      const overlap = body.radius - distance
      if (best && best.overlap >= overlap) continue
      const n =
        distance > 1e-12
          ? center.clone().sub(closest).divideScalar(distance)
          : triangle.getNormal(new Vector3())
      n.applyQuaternion(mesh.orientation)
      if (distance <= 1e-12) {
        const arm = body.position.clone().sub(mesh.position)
        const surfaceVelocity = arm.crossVectors(mesh.spin, arm).add(mesh.velocity)
        if (n.dot(body.velocity) > n.dot(surfaceVelocity)) n.negate()
      }
      best = { n, overlap, points: [body.position.clone().addScaledVector(n, -body.radius)] }
    } else {
      const hit = polyContact([local(triangle.a), local(triangle.b), local(triangle.c)], body)
      if (!hit) continue
      if (!best || hit.overlap > best.overlap + eps) best = hit
      else if (Math.abs(hit.overlap - best.overlap) <= eps && hit.n.dot(best.n) > 1 - 1e-10)
        best.points.push(...hit.points)
    }
  }
  if (best && best.points.length > 1) best.points = spread(best.points, eps)
  return best
}

export function meshEntry(mesh: Body, body: Body, velocity: Vector3, acceleration: Vector3) {
  if (!velocity.lengthSq() && !acceleration.lengthSq()) return
  const r = body.radius
  const p = body.position.clone().sub(mesh.position).applyQuaternion(mesh.inverse)
  const v = velocity.clone().applyQuaternion(mesh.inverse)
  const a = acceleration.clone().applyQuaternion(mesh.inverse)
  const end = p.clone().add(v).add(a)
  const reach = body.bound + eps + v.length() + a.length()
  const rotation = body.inverse.clone().multiply(mesh.orientation)
  const local = (q: Vector3) => q.clone().sub(p).applyQuaternion(rotation)
  const motion = velocity.clone().applyQuaternion(body.inverse)
  const curve = acceleration.clone().applyQuaternion(body.inverse)
  const origin = new Vector3()
  const point = new Vector3(),
    closest = new Vector3()
  let first = 1
  const touching = (face: Triangle, q: Vector3) =>
    face.closestPointToPoint(q, closest).distanceToSquared(q) <= (r + eps) ** 2
  for (const triangle of nearby(mesh, p, reach, closest)) {
    if (!r) {
      const points = [local(triangle.a), local(triangle.b), local(triangle.c)]
      const t = sweptAxes(origin, motion, curve, eps, (test) =>
        polyAxes(points, body, (axis, lo, hi) => test(axis, (hi - lo) / 2, (lo + hi) / 2)),
      )
      if (t !== undefined && t < first) first = t
      continue
    }
    // Existing contacts at either endpoint stay on the discrete path.
    if (closest.distanceToSquared(p) <= (r + eps) ** 2 || touching(triangle, end)) return
    // The distance to the supporting plane, each line and each vertex is
    // the length of a quadratic vector. At first touch one of these roots
    // must also lie on the finite triangle. Reject extensions by measuring
    // to the closest point on the actual surface at the candidate time.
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
  if (first === 1) return
  // A shared edge may yield a sweep on one face while the primitive
  // already touches another. Preserve discrete response in that case.
  if (
    !r &&
    (meshContact(body, mesh) ||
      meshContact({ ...body, position: body.position.clone().add(velocity).add(acceleration) }, mesh))
  )
    return
  return first
}

// Query each candidate face independently. A separating direction for
// one triangle need not separate a nonconvex mesh from the moving body.
export function meshArcEntry(
  mesh: Body,
  body: Body,
  reach: number,
  curvature: number,
  at: (body: Body, t: number) => Body,
) {
  const center = body.position.clone().sub(mesh.position).applyQuaternion(mesh.inverse)
  const closest = new Vector3()
  const poses = new Map<number, { a: Body; b: Body }>([[0, { a: body, b: mesh }]])
  function pose(t: number) {
    let pair = poses.get(t)
    if (!pair) {
      pair = { a: at(body, t), b: at(mesh, t) }
      if (poses.size < 256) poses.set(t, pair)
    }
    return pair
  }
  if (meshContact(body, mesh)) return
  const end = pose(1)
  if (meshContact(end.a, end.b)) return
  let first = 1
  for (const triangle of nearby(mesh, center, reach + eps, closest)) {
    const vertices = [triangle.a, triangle.b, triangle.c]
    const t = searchArc(
      (time) => {
        const { a, b } = pose(time)
        const center = a.position.clone().sub(b.position).applyQuaternion(b.inverse)
        const n = new Vector3()
        let gap = -Infinity
        if (a.radius) {
          triangle.closestPointToPoint(center, n)
          n.subVectors(center, n)
          gap = n.length() - a.radius
          n.normalize().applyQuaternion(b.orientation)
        } else {
          const rotation = a.inverse.clone().multiply(b.orientation)
          const points = vertices.map((v) => v.clone().sub(center).applyQuaternion(rotation))
          polyAxes(points, a, (axis, lo, hi) => {
            if (Math.max(lo, -hi) > gap) {
              gap = Math.max(lo, -hi)
              n.copy(axis).multiplyScalar(lo > -hi ? -1 : 1)
            }
            return true
          })
          n.applyQuaternion(a.orientation)
        }
        return { t: time, a, b, n, gap }
      },
      ({ a, b }, n) => {
        const support = a.radius || extent(a, n.clone().applyQuaternion(a.inverse))
        const local = n.clone().applyQuaternion(b.inverse)
        const far = Math.max(triangle.a.dot(local), triangle.b.dot(local), triangle.c.dot(local))
        return a.position.clone().sub(b.position).dot(n) - support - far
      },
      curvature,
      eps,
    )
    if (t !== undefined && t < first) first = t
  }
  if (first < 1) return first
}
