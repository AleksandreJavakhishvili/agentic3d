import type { ContactBody } from './pair-contact.js'
import { meshPatch, nearby, nearestSphere, sweepMesh } from './mesh-query.js'
import { arcDeparture, searchArc } from './arc-crossing.js'
import { triangleGap, triangleSupport } from './crossing-path.js'
import { Vector3 } from 'three'
import { type Manifold } from './contact.js'
import type { Body } from './native.js'

const eps = 1e-8
// A two-sided surface. Query in its scaled local frame and report
// normals from the mesh toward the moving primitive.
export function meshContact(body: ContactBody, mesh: ContactBody): Manifold | undefined {
  const center = body.position.clone().sub(mesh.position).applyQuaternion(mesh.inverse)
  if (body.radius) return nearestSphere(mesh, body, center, body.bound + eps)
  return meshPatch(mesh, body, center, body.bound + eps)
}

export function meshEntry(
  mesh: Body,
  body: Body,
  velocity: Vector3,
  acceleration: Vector3,
  entry: boolean,
) {
  if (!velocity.lengthSq() && !acceleration.lengthSq()) return
  return sweepMesh(mesh, body, velocity, acceleration, eps, entry)
}

// Query each candidate face independently. A separating direction for
// one triangle need not separate a nonconvex mesh from the moving body.
export function meshArcEntry(
  mesh: Body,
  body: Body,
  reach: number,
  curvature: number,
  at: (body: Body, t: number) => Body,
  entry: boolean,
) {
  const center = body.position.clone().sub(mesh.position).applyQuaternion(mesh.inverse)
  const poses = new Map<number, { a: Body; b: Body }>([[0, { a: body, b: mesh }]])
  function pose(t: number) {
    let pair = poses.get(t)
    if (!pair) {
      pair = { a: at(body, t), b: at(mesh, t) }
      if (poses.size < 256) poses.set(t, pair)
    }
    return pair
  }
  function gapAt(time: number) {
    const { a, b } = pose(time)
    const contact = meshContact(a, b)
    return contact ? -contact.overlap : Infinity
  }
  const from = arcDeparture(entry, gapAt(0), eps, gapAt)
  if (from === undefined) return
  if (!entry) {
    const end = pose(1)
    if (meshContact(end.a, end.b)) return
  }
  let first = 1
  for (const triangle of nearby(mesh.instance.contactMesh!, center, reach + eps)) {
    const vertices = [triangle.a, triangle.b, triangle.c]
    const sample = (time: number) => {
      const { a, b } = pose(time)
      const center = a.position.clone().sub(b.position).applyQuaternion(b.inverse)
      const n = new Vector3()
      let gap: number
      if (a.radius) {
        triangle.closestPointToPoint(center, n)
        n.subVectors(center, n)
        gap = n.length() - a.radius
        n.normalize().applyQuaternion(b.orientation)
      } else {
        const rotation = a.inverse.clone().multiply(b.orientation)
        const points = vertices.map((v) => v.clone().sub(center).applyQuaternion(rotation))
        gap = triangleGap(points, a.instance.half, !!a.cylinder, n)
        n.applyQuaternion(a.orientation)
      }
      return { t: time, a, b, n, gap }
    }
    const t = searchArc(
      sample,
      ({ a, b }, n) => {
        const support =
          a.radius ||
          triangleSupport(n.clone().applyQuaternion(a.inverse), a.instance.half, !!a.cylinder)
        const local = n.clone().applyQuaternion(b.inverse)
        const far = Math.max(triangle.a.dot(local), triangle.b.dot(local), triangle.c.dot(local))
        return a.position.clone().sub(b.position).dot(n) - support - far
      },
      curvature,
      eps,
      entry,
      0,
      0,
      sample(from),
    )
    if (t !== undefined && t < first) first = t
  }
  if (first < 1) return first
}
