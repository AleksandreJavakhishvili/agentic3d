import { Vector3 } from 'three'
import { sphereDistance } from './query.js'

// A support function returns the extreme offset along a unit world direction.
// Keep spherical radii separate so a ball and a capsule have point and segment cores.
export type Convex = {
  support: (direction: Vector3) => Vector3
  radius: number
  bound: number
  ball?: boolean
}
type Vertex = { delta: Vector3; target: Vector3 }
type Closest = { delta: Vector3; target: Vector3; simplex: Vertex[] }

// Reduce a GJK simplex to the feature nearest the origin. Carry the same
// barycentric weights back to the target so we can report its contact point.
function closest(vertices: Vertex[]): Closest | null {
  let best = Infinity
  let result: Closest | undefined
  function consider(feature: Vertex[], weights: number[], v: Vector3) {
    const d = v.lengthSq()
    if (d >= best) return
    best = d
    const target = new Vector3()
    feature.forEach((p, i) => target.addScaledVector(p.target, weights[i]))
    result = { delta: v.clone(), target, simplex: feature }
  }
  for (const a of vertices) consider([a], [1], a.delta)
  let outside = false
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i]
    for (let j = i + 1; j < vertices.length; j++) {
      const b = vertices[j]
      const ab = b.delta.clone().sub(a.delta)
      const t = -a.delta.dot(ab) / ab.lengthSq()
      if (t > 0 && t < 1)
        consider(
          [a, b],
          [1 - t, t],
          new Vector3().crossVectors(ab, a.delta).cross(ab).divideScalar(ab.lengthSq()),
        )
      for (let k = j + 1; k < vertices.length; k++) {
        const c = vertices[k]
        const ac = c.delta.clone().sub(a.delta)
        const n = new Vector3().crossVectors(ab, ac)
        const square = n.lengthSq()
        if (square <= 1e-26 * ab.lengthSq() * ac.lengthSq()) {
          outside = true
          continue
        }
        if (vertices.length === 4) {
          const opposite = vertices[6 - i - j - k].delta.clone().sub(a.delta)
          // A nearly flat tetrahedron can give contradictory face signs.
          // Require a resolved interior before treating it as overlap.
          const height = opposite.dot(n)
          if (
            Math.abs(height) <=
              1e-13 * Math.sqrt(square) * Math.max(ab.length(), ac.length(), opposite.length()) ||
            a.delta.dot(n) * height >= 0
          )
            outside = true
        }
        const u = new Vector3().crossVectors(ac, a.delta).dot(n) / square
        const w = new Vector3().crossVectors(a.delta, ab).dot(n) / square
        if (u > 0 && w > 0 && u + w < 1)
          consider([a, b, c], [1 - u - w, u, w], n.multiplyScalar(a.delta.dot(n) / square))
      }
    }
  }
  return vertices.length === 4 && !outside ? null : result!
}

type XYZ = [number, number, number]
export type CastContact = {
  distance: number
  center: XYZ
  point: XYZ | null
  normal: XYZ | null
  initialContact: boolean
}

export function sweepConvex(
  probe: Convex,
  origin: Vector3,
  direction: Vector3,
  target: Convex,
  center: Vector3,
  range: number,
): CastContact | null {
  const start = origin.clone().sub(center)
  const extent = probe.bound + target.bound
  const eps = 1e-9 * Math.max(1, extent) + 64 * Number.EPSILON * (start.length() + extent)
  // Reject targets outside the bounding sphere of the closest path point.
  const projection = Math.max(0, Math.min(range, -start.dot(direction)))
  if (start.clone().addScaledVector(direction, projection).length() > extent + eps) return null

  const radius = probe.radius + target.radius
  if (probe.ball && target.ball && start.length() > radius) {
    const distance = sphereDistance(start, direction, radius)
    if (distance > range) return null
    const normal = start.addScaledVector(direction, distance).normalize()
    return {
      distance,
      initialContact: false,
      center: origin.clone().addScaledVector(direction, distance).toArray(),
      normal: normal.toArray(),
      point: center.clone().addScaledVector(normal, target.radius).toArray(),
    }
  }
  let distance = 0
  let simplex: Vertex[] = []
  const n = start.lengthSq() ? start.clone().normalize() : direction.clone().negate()
  let plane = n.clone()
  const offset = start.clone()
  for (let iteration = 0; iteration < 96; iteration++) {
    const point = target.support(n)
    const delta = probe.support(n.clone().negate()).sub(point).add(offset)
    // The support plane bounds how far we can advance without passing first contact.
    const gap = n.dot(delta) - radius
    if (gap > eps / 4) {
      const closing = -n.dot(direction)
      if (closing <= 0 || gap > closing * (range - distance) + eps) return null
      const next = Math.min(range, distance + gap / closing)
      const advance = next - distance
      distance = next
      plane = n.clone()
      offset.copy(start).addScaledVector(direction, distance)
      delta.addScaledVector(direction, advance)
      for (const p of simplex) p.delta.addScaledVector(direction, advance)
    }
    const vertex = { delta, target: point }
    simplex.push(vertex)
    const near = closest(simplex)
    if (!near || near.delta.length() <= radius + eps) {
      if (!distance)
        return { distance: 0, initialContact: true, center: origin.toArray(), normal: null, point: null }
      const normal = near && near.delta.length() > eps ? near.delta.normalize() : plane
      return {
        distance,
        initialContact: false,
        center: origin.clone().addScaledVector(direction, distance).toArray(),
        normal: normal.toArray(),
        point: (near?.target ?? point)
          .clone()
          .addScaledVector(normal, target.radius)
          .add(center)
          .toArray(),
      }
    }
    n.copy(near.delta).normalize()
    // If roundoff discards the new support point, the same simplex would
    // repeat forever. Rebuild from its separating direction at this distance.
    simplex = near.simplex.includes(vertex) ? near.simplex : []
  }
  throw Error('Convex cast did not converge within 96 iterations')
}
