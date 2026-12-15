import { castOriented } from './oriented-cast.js'
import { castRounded } from './rounded-cast.js'
import { castBoxes, alignedBoxes } from './box-cast.js'
import { exactContact, exactSphereEntry } from './exact-contact.js'
import { Vector3, type Quaternion } from 'three'
import { boxPathEntry } from './sphere-entry.js'
import { sphereDistance } from './query.js'

// A support function returns the extreme offset along a unit world direction.
// Keep spherical radii separate so a ball and a capsule have point and segment cores.
export type Convex = {
  support: (direction: Vector3) => Vector3
  radius: number
  bound: number
  ball?: boolean
  box?: { half: Vector3; rotation: Quaternion; inverse: Quaternion }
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
  const initial = start.length()
  const roundoff = 64 * Number.EPSILON * (initial + extent)
  const eps = 1e-9 * Math.max(1, extent) + roundoff
  // Reject targets outside the bounding sphere of the closest path point.
  const projection = Math.max(0, Math.min(range, -start.dot(direction)))
  const closestRadius = start.clone().addScaledVector(direction, projection).length()
  if (closestRadius > extent + eps) return null

  const boxes = alignedBoxes(probe, target)
  if (boxes) {
    if (probe.radius || target.radius)
      return castRounded(
        origin,
        boxes.h,
        direction,
        center,
        boxes.k,
        range,
        probe.radius,
        target.radius,
        roundoff,
      )
    return castBoxes(origin, boxes.h, direction, center, boxes.k, range, roundoff)
  }
  if (probe.box && target.box && !probe.radius && !target.radius)
    return castOriented(origin, probe.box, direction, center, target.box, range, roundoff)
  if (!range) {
    const check = exactContact(probe, origin, target, center, eps * 4)
    if (check)
      return check.status === 'separated'
        ? null
        : { distance: 0, initialContact: true, center: origin.toArray(), normal: null, point: null }
  }
  const radius = probe.radius + target.radius
  if (probe.ball && target.ball) {
    const sensitive =
      Math.abs(initial - radius) <= roundoff || Math.abs(closestRadius - radius) <= roundoff
    const distance = sensitive
      ? exactSphereEntry(origin, direction, center, probe.radius, target.radius, range)
      : initial <= radius
        ? 0
        : sphereDistance(start, direction, radius)
    if (distance === 0)
      return { distance, initialContact: true, center: origin.toArray(), normal: null, point: null }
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
  // A tiny separation error near a grazing edge can reverse the order of
  // two hits. Solve the sphere path per box feature in either body order.
  const box = probe.ball ? target.box : target.ball ? probe.box : undefined
  if (box) {
    const p = start.clone().applyQuaternion(box.inverse)
    const delta = p.clone().clamp(box.half.clone().negate(), box.half).sub(p)
    if (delta.lengthSq() <= radius * radius)
      return { distance: 0, initialContact: true, center: origin.toArray(), normal: null, point: null }
    if (!range) return null
    const v = direction.clone().applyQuaternion(box.inverse)
    const distance = boxPathEntry(p, v, new Vector3(), radius, box.half, range)
    if (distance === undefined) return null
    const at = origin.clone().addScaledVector(direction, distance)
    p.addScaledVector(v, distance)
    const nearest = p.clone().clamp(box.half.clone().negate(), box.half)
    const normal = p.sub(nearest).normalize().applyQuaternion(box.rotation)
    const point = target.ball
      ? center.clone().addScaledVector(normal, target.radius)
      : at.clone().addScaledVector(normal, -probe.radius)
    return {
      distance,
      initialContact: false,
      center: at.toArray(),
      normal: normal.toArray(),
      point: point.toArray(),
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
    // A normal gap of g corresponds to g/closing along the path. Tighten
    // the stopping tolerance at grazing angles, down to the roundoff floor.
    const closing = -n.dot(direction)
    const tolerance = distance ? Math.max(roundoff * 4, eps * Math.abs(closing)) : eps
    if (gap > tolerance / 4) {
      if (closing <= 0 || gap > closing * (range - distance) + tolerance) return null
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
    const separation = near?.delta.length() ?? 0
    const slope =
      near && separation > eps
        ? Math.abs(near.delta.dot(direction) / separation)
        : Math.abs(plane.dot(direction))
    if (!near || separation <= radius + (distance ? Math.max(roundoff * 4, eps * slope) : eps)) {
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
