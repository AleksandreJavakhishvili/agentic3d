import { orientedSeparation } from './oriented-cast.js'
import { roundedSeparation } from './rounded-cast.js'
import { alignedBoxes, boxSeparation, boxGeometry } from './box-cast.js'
import { exactContact } from './exact-contact.js'
import { Vector3 } from 'three'
import type { Convex } from './convex-cast.js'

export type CastBounds =
  | {
      status: 'unresolved'
      reason: 'initial contact' | 'degenerate' | 'iteration limit' | 'roundoff'
      iterations: number
    }
  | {
      status: 'bounded'
      lowerMm: number
      upperMm: number
      iterations: number
      separatingAxis: [number, number, number]
      witnessPoint: [number, number, number]
    }

// A thin projected triangle often subtracts nearly equal products. Recover
// each multiplication's low bits before taking the determinant (Dekker split).
function productError(a: number, b: number, product: number) {
  const x = 134217729 * a,
    y = 134217729 * b
  const ah = x - (x - a),
    bh = y - (y - b)
  const al = a - ah,
    bl = b - bh
  return ah * bh - product + ah * bl + al * bh + al * bl
}
function cross(a: Vector3, b: Vector3) {
  const x = a.x * b.y,
    y = a.y * b.x
  return x - y + (productError(a.x, b.y, x) - productError(a.y, b.x, y))
}

type ExactContact = NonNullable<ReturnType<typeof exactContact>>
type Separation = {
  exact?: ExactContact['exact']
  status: 'separated'
  gapMm: number
  separatingAxis: [number, number, number]
}

// The minimum projection of a translated convex body onto a fixed axis
// occurs at one of the endpoints. A positive gap separates the full sweep.
export function sweepSeparation(
  probe: Convex,
  origin: Vector3,
  d: Vector3,
  target: Convex,
  center: Vector3,
  range: number,
): Separation | null {
  const offset = center.clone().sub(origin)
  const eps = 256 * Number.EPSILON * Math.max(1, offset.length() + probe.bound + target.bound + range)
  function check(n: Vector3, point = supportPoint(probe, target, offset, n).point): Separation | null {
    const gap = Math.min(0, range * d.dot(n)) - n.dot(point) - eps
    return gap > 0 ? { status: 'separated', gapMm: gap, separatingAxis: n.toArray() } : null
  }
  // Try the closest approach of the centers before refining oblique faces.
  const closest = d
    .clone()
    .multiplyScalar(Math.max(0, Math.min(range, d.dot(offset))))
    .sub(offset)
  if (closest.lengthSq() > 0) {
    const direct = check(closest.normalize())
    if (direct) return direct
  }
  if (!range) {
    const exact = exactContact(probe, origin, target, center)
    if (exact) return exact.status === 'separated' && exact.gapMm > 0 ? exact : null
  }
  const boxes = alignedBoxes(probe, target)
  if (boxes) {
    if (probe.radius || target.radius) {
      const result = roundedSeparation(
        boxGeometry(origin, boxes.h, d, center, boxes.k, range, probe.radius, target.radius),
      )
      // The exact lower bound rounds down to a power of two. Prefer a
      // tighter support-plane gap when it survives floating-point padding.
      if (!result) return null
      const plane = check(new Vector3(...result.separatingAxis))
      return plane && plane.gapMm > result.gapMm ? plane : result
    }
    return boxSeparation(origin, boxes.h, d, center, boxes.k, range)
  }
  // The entry solver visits only planes facing against travel. Search both
  // hemispheres, always checking gaps against the original finite segment.
  for (const axis of [d, d.clone().negate()]) {
    const result = search(probe, origin, axis, target, center, (n, point) => {
      const plane = check(n, point)
      if (plane) return plane
      const perpendicular = n.clone().addScaledVector(d, -n.dot(d))
      return perpendicular.lengthSq() > 1e-20 ? check(perpendicular.normalize()) : null
    })
    if (result.status === 'separated') return result
  }
  if (probe.box && target.box && !probe.radius && !target.radius)
    return orientedSeparation(origin, probe.box, d, center, target.box, range)
  return null
}

function supportPoint(probe: Convex, target: Convex, offset: Vector3, dir: Vector3) {
  const targetPoint = target.support(dir).addScaledVector(dir, target.radius)
  const point = targetPoint
    .clone()
    .sub(probe.support(dir.clone().negate()))
    .add(offset)
    .addScaledVector(dir, probe.radius)
  return { targetPoint, point }
}

// Solve for the first intersection of a line with target - probe. In a basis
// whose Z axis is travel, minimize z subject to x=y=0. A triangle of feasible
// points gives an upper bound. Its parallel support plane gives a lower bound.
// This calculation never reads the sweep distance, normal or GJK simplex.
export function castBounds(
  probe: Convex,
  origin: Vector3,
  d: Vector3,
  target: Convex,
  center: Vector3,
  relativeScale = 1,
): CastBounds {
  const result = search(probe, origin, d, target, center, undefined, relativeScale)
  if (result.status !== 'bounded') return result
  if (result.upperMm < 0)
    return { status: 'unresolved', reason: 'roundoff', iterations: result.iterations }
  const { witnessMm, ...bounds } = result
  return { ...bounds, lowerMm: Math.max(0, bounds.lowerMm) }
}

type LineBounds =
  | Extract<CastBounds, { status: 'unresolved' }>
  | (Extract<CastBounds, { status: 'bounded' }> & { witnessMm: number })

export type OverlapCheck =
  | ExactContact
  | { status: 'overlap'; witnessPoint: [number, number, number]; iterations: number }
  | { status: 'unresolved'; iterations: number }
  | Separation

// Intersect the full line with target minus probe from opposite directions.
// Negative entries on both sides bracket zero displacement. Interpolating the
// corresponding target points gives a common point by convexity. Use the
// actual feasible coordinates for interpolation, before roundoff padding.
export function checkOverlap(
  probe: Convex,
  origin: Vector3,
  target: Convex,
  center: Vector3,
): OverlapCheck {
  const exact = exactContact(probe, origin, target, center)
  if (exact) return exact
  const axis = center.clone().sub(origin)
  if (axis.lengthSq() === 0) axis.set(1, 0, 0)
  else axis.normalize()
  const left = search(probe, origin, axis, target, center)
  const right = search(probe, origin, axis.clone().negate(), target, center)
  const iterations = left.iterations + right.iterations
  if (left.status === 'bounded' && right.status === 'bounded' && left.upperMm < 0 && right.upperMm < 0) {
    const t = left.witnessMm / (left.witnessMm + right.witnessMm)
    const common = new Vector3(...left.witnessPoint).lerp(new Vector3(...right.witnessPoint), t)
    return { status: 'overlap', witnessPoint: common.toArray(), iterations }
  }
  return sweepSeparation(probe, origin, axis, target, center, 0) ?? { status: 'unresolved', iterations }
}

function search<T = never>(
  probe: Convex,
  origin: Vector3,
  d: Vector3,
  target: Convex,
  center: Vector3,
  visit?: (n: Vector3, point: Vector3) => T | null,
  relativeScale = 1,
): LineBounds | T {
  const offset = center.clone().sub(origin)
  const u = new Vector3()
    .crossVectors(d, Math.abs(d.z) < 0.8 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0))
    .normalize()
  const v = new Vector3().crossVectors(d, u)
  const size = Math.max(1, offset.length() + probe.bound + target.bound)
  const eps = 256 * Number.EPSILON * size
  const tolerance = Math.max(1e-8 * Math.min(1, relativeScale), eps * 16)
  // Artificial columns seed a feasible basis. They are never accepted as witnesses.
  const h = size * 1e5
  const vertices = [new Vector3(size, 0, h), new Vector3(-size, size, h), new Vector3(-size, -size, h)]
  const targets: (Vector3 | undefined)[] = [undefined, undefined, undefined]
  const separatingAxis = new Vector3()
  let lower = -Infinity
  for (let iterations = 1; iterations <= 128; iterations++) {
    const [a, b, c] = vertices
    const weights = [cross(b, c), cross(c, a), cross(a, b)]
    const det = weights[0] + weights[1] + weights[2]
    if (!(det > 0) || weights.some((w) => w < 0))
      return { status: 'unresolved', reason: 'degenerate', iterations }
    const n = b.clone().sub(a).cross(c.clone().sub(a)).negate()
    n.z = -det
    n.normalize()
    if (!(n.z < 0)) return { status: 'unresolved', reason: 'degenerate', iterations }
    const dir = u.clone().multiplyScalar(n.x).addScaledVector(v, n.y).addScaledVector(d, n.z).normalize()
    const { targetPoint, point } = supportPoint(probe, target, offset, dir)
    const result = visit?.(dir, point)
    if (result) return result
    const w = new Vector3(u.dot(point), v.dot(point), d.dot(point))
    const closing = -d.dot(dir)
    if (!(closing > 0)) return { status: 'unresolved', reason: 'degenerate', iterations }
    const plane = (-dir.dot(point) - eps) / closing
    if (plane > lower) {
      lower = plane
      separatingAxis.copy(dir)
    }
    const witnessMm = (weights[0] * a.z + weights[1] * b.z + weights[2] * c.z) / det
    const upper = witnessMm + eps
    if (targets.every((r, i) => r || weights[i] === 0) && upper - lower <= tolerance) {
      // Reject an ill-conditioned barycentric reconstruction even if the two
      // scalar bounds happen to agree.
      const residual =
        Math.hypot(
          weights[0] * a.x + weights[1] * b.x + weights[2] * c.x,
          weights[0] * a.y + weights[1] * b.y + weights[2] * c.y,
        ) / det
      if (!(lower <= upper) || !(residual <= eps))
        return { status: 'unresolved', reason: 'roundoff', iterations }
      const witness = center.clone()
      targets.forEach((p, i) => {
        if (p) witness.addScaledVector(p, weights[i] / det)
      })
      return {
        status: 'bounded',
        lowerMm: lower,
        witnessMm,
        upperMm: upper,
        iterations,
        separatingAxis: separatingAxis.toArray(),
        witnessPoint: witness.toArray(),
      }
    }
    // Pivot in the support point, keeping the projected origin in the triangle.
    // Maximize the replaced area among valid pivots to avoid sliver triangles.
    let best = -1,
      area = 0
    for (let i = 0; i < 3; i++) {
      const p = vertices[(i + 1) % 3],
        q = vertices[(i + 2) % 3]
      const x = cross(q, w),
        y = cross(w, p)
      const next = weights[i] + x + y
      if (x >= 0 && y >= 0 && next > area) {
        best = i
        area = next
      }
    }
    if (best < 0) return { status: 'unresolved', reason: 'degenerate', iterations }
    vertices[best] = w
    targets[best] = targetPoint
  }
  return { status: 'unresolved', reason: 'iteration limit', iterations: 128 }
}
