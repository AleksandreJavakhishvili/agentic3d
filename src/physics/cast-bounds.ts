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
): CastBounds {
  const offset = center.clone().sub(origin)
  const u = new Vector3()
    .crossVectors(d, Math.abs(d.z) < 0.8 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0))
    .normalize()
  const v = new Vector3().crossVectors(d, u)
  const size = Math.max(1, offset.length() + probe.bound + target.bound)
  const eps = 256 * Number.EPSILON * size
  const tolerance = Math.max(1e-8, eps * 16)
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
    const targetPoint = target.support(dir).addScaledVector(dir, target.radius)
    const point = targetPoint
      .clone()
      .sub(probe.support(dir.clone().negate()))
      .add(offset)
      .addScaledVector(dir, probe.radius)
    const w = new Vector3(u.dot(point), v.dot(point), d.dot(point))
    const closing = -d.dot(dir)
    if (!(closing > 0)) return { status: 'unresolved', reason: 'degenerate', iterations }
    const plane = (-dir.dot(point) - eps) / closing
    if (plane > lower) {
      lower = plane
      separatingAxis.copy(dir)
    }
    const upper = (weights[0] * a.z + weights[1] * b.z + weights[2] * c.z) / det + eps
    if (targets.every((r, i) => r || weights[i] === 0) && upper - lower <= tolerance) {
      // Reject an ill-conditioned barycentric reconstruction even if the two
      // scalar bounds happen to agree.
      const residual =
        Math.hypot(
          weights[0] * a.x + weights[1] * b.x + weights[2] * c.x,
          weights[0] * a.y + weights[1] * b.y + weights[2] * c.y,
        ) / det
      if (!(lower <= upper) || upper < 0 || !(residual <= eps))
        return { status: 'unresolved', reason: 'roundoff', iterations }
      const witness = center.clone()
      targets.forEach((p, i) => {
        if (p) witness.addScaledVector(p, weights[i] / det)
      })
      return {
        status: 'bounded',
        lowerMm: Math.max(0, lower),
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
