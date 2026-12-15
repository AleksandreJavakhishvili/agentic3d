import { Vector3 } from 'three'
import type { Convex } from './convex-cast.js'
import { binaryTerm, ratioPower, scaledIntegers } from './dyadic.js'

const zero = new Vector3()
export function alignedCore(c: Convex) {
  if (c.ball) return zero
  if (!c.box) return
  const { rotation: r, half } = c.box
  if (r.x === 0 && r.y === 0 && r.z === 0 && Math.abs(r.w) === 1) return half
}

// Rounded axis-aligned boxes include spheres (zero core) and ordinary boxes
// (zero radius). Skip integer work in the fast path away from the boundary.
export function exactContact(a: Convex, p: Vector3, b: Convex, q: Vector3, nearOnly?: number) {
  const h = alignedCore(a),
    k = alignedCore(b)
  if (!h || !k) return
  if (nearOnly !== undefined) {
    const x = Math.abs(p.x - q.x) - h.x - k.x,
      y = Math.abs(p.y - q.y) - h.y - k.y,
      z = Math.abs(p.z - q.z) - h.z - k.z
    const r = a.radius + b.radius
    const gap = r ? Math.hypot(Math.max(0, x), Math.max(0, y), Math.max(0, z)) - r : Math.max(x, y, z)
    if (Math.abs(gap) > nearOnly) return
  }
  const { ints, shift } = scaledIntegers([...p, ...q, ...h, ...k, a.radius, b.radius])
  const radius = ints[12] + ints[13]
  const gaps = [0, 1, 2].map((i) => {
    const delta = ints[i] - ints[i + 3]
    return (delta < 0n ? -delta : delta) - ints[i + 6] - ints[i + 9]
  })
  const outside = gaps.map((x) => (x > 0n ? x : 0n))
  const largest = gaps.reduce((x, y) => (x > y ? x : y))
  const residual = radius === 0n ? largest : outside.reduce((d, x) => d + x * x, -radius * radius)
  const exact = {
    numerator: String(residual),
    denominatorPower: shift * (radius === 0n ? 1 : 2),
    unit: radius === 0n ? 'mm' : 'mm²',
  }
  if (residual > 0n) {
    // For d = length(outside), d-r = (d²-r²)/(d+r). L1 bounds d
    // from above. Round the ratio down to a power of two for a safe gap.
    const denom = radius === 0n ? 1n : outside.reduce((s, x) => s + x, radius)
    const gapMm = 2 ** (ratioPower(residual, denom) - shift)
    const axis = new Vector3()
    const max = largest.toString(2).length
    outside.forEach((x, i) => {
      const sign = ints[i] < ints[i + 3] ? -1 : 1
      axis.setComponent(i, sign * Number(x >> BigInt(Math.max(0, max - 53))))
    })
    return { status: 'separated' as const, gapMm, separatingAxis: axis.normalize().toArray(), exact }
  }
  return {
    status: residual === 0n ? ('touching' as const) : ('overlap' as const),
    witnessPoint: coreWitness(p, h, q, k, a.radius, b.radius).toArray(),
    iterations: 0,
    exact,
  }
}

// The nearest points of the cores agree on overlapping intervals. Split
// the remaining offsets in proportion to each rounding radius.
export function coreWitness(p: Vector3, h: Vector3, q: Vector3, k: Vector3, r1: number, r2: number) {
  const point = new Vector3()
  const t = r1 + r2 === 0 ? 0 : r1 / (r1 + r2)
  for (let i = 0; i < 3; i++) {
    const x = p.getComponent(i),
      y = q.getComponent(i)
    const u = h.getComponent(i),
      v = k.getComponent(i)
    if (Math.abs(x - y) <= u + v) {
      const lo = Math.max(x - u, y - v),
        hi = Math.min(x + u, y + v)
      point.setComponent(i, lo + (hi - lo) * 0.5)
    } else {
      const sign = Math.sign(y - x)
      const start = x + sign * u,
        end = y - sign * v
      point.setComponent(i, start + (end - start) * t)
    }
  }
  return point
}

// Solve A t² + 2 B t + C = 0 near the start, tangency or the range
// endpoint. The first root can be far smaller than the rounding error of
// the two terms in the usual quadratic formula. Test whether a given
// binary64 value precedes entry using only integer products and shifts.
export function exactSphereEntry(
  origin: Vector3,
  direction: Vector3,
  center: Vector3,
  r1: number,
  r2: number,
  range: number,
) {
  const { ints } = scaledIntegers([...origin, ...center, ...direction, r1, r2])
  let a = 0n,
    b = 0n,
    c = -((ints[9] + ints[10]) ** 2n)
  for (let i = 0; i < 3; i++) {
    const p = ints[i] - ints[i + 3],
      d = ints[i + 6]
    a += d * d
    b += p * d
    c += p * p
  }
  if (c <= 0n) return 0
  if (b >= 0n || b * b < a * c) return Infinity
  // Only the descending branch outside the sphere precedes the first
  // root. A positive value on the ascending branch is already past exit.
  return firstDistance(range, (t, scale) => {
    const slope = a * t + b * scale
    return slope < 0n && (slope + b * scale) * t + c * scale * scale > 0n
  })
}

export function firstDistance(range: number, precedes: (t: bigint, scale: bigint) => boolean) {
  function before(bits: bigint) {
    const { integer, power } = binaryTerm(bits)
    return precedes(integer << BigInt(Math.max(0, power)), 1n << BigInt(Math.max(0, -power)))
  }
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, range)
  let lo = 0n,
    hi = view.getBigUint64(0)
  if (before(hi)) return Infinity
  // Nonnegative finite floats are sorted by their unsigned bit patterns.
  // Return the first representable distance at or after entry.
  while (hi - lo > 1n) {
    const mid = (lo + hi) >> 1n
    if (before(mid)) lo = mid
    else hi = mid
  }
  view.setBigUint64(0, hi)
  return view.getFloat64(0)
}
