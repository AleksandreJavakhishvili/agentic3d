import { Vector3 } from 'three'
import { boxGeometry } from './box-cast.js'
import type { CastContact } from './convex-cast.js'
import { ratioPower } from './dyadic.js'
import { coreWitness, firstDistance } from './exact-contact.js'
import { boxPathEntry } from './crossing-path.js'

type Geometry = ReturnType<typeof boxGeometry>

// At t=n/d, offsets are signed distances outside each slab in units
// 1/(d*scale). The derivative of squared distance has the sign of slope.
function evaluate(g: Geometry, n: bigint, d: bigint) {
  const offset = g.delta.map((p, i) => {
    const x = p * d + g.rate[i] * n,
      h = g.radius[i] * d
    return x > h ? x - h : x < -h ? x + h : 0n
  })
  const slope = offset.reduce((sum, x, i) => sum + x * g.rate[i], 0n)
  const r = g.rounding * d
  const residual = offset.reduce((sum, x) => sum + x * x, -r * r)
  return { n, d, offset, slope, residual }
}

// Squared distance to the combined core is convex. Its derivative is
// affine between successive face crossings. Interpolate the first change
// of sign using exact rational coordinates, including a flat minimum.
function minimum(g: Geometry) {
  let lo = evaluate(g, 0n, 1n)
  if (lo.slope >= 0n) return lo
  const scale = 1n << BigInt(g.shift)
  const end = evaluate(g, g.limit, scale)
  if (end.slope <= 0n) return end
  const cuts = [{ n: g.limit, d: scale }]
  g.rate.forEach((v, i) => {
    if (!v) return
    const d = v < 0n ? -v : v,
      p = v < 0n ? g.delta[i] : -g.delta[i]
    for (const n of [p - g.radius[i], p + g.radius[i]]) {
      if (n > 0n && n * scale < g.limit * d) cuts.push({ n, d })
    }
  })
  cuts.sort((a, b) => Math.sign(Number(a.n * b.d - b.n * a.d)))
  for (const { n, d } of cuts) {
    const hi = evaluate(g, n, d)
    if (hi.slope === 0n) return hi
    if (hi.slope > 0n)
      return evaluate(g, lo.n * hi.slope - hi.n * lo.slope, lo.d * hi.slope - hi.d * lo.slope)
    lo = hi
  }
  throw Error('Missing rounded box minimum')
}

function unitOffset(offset: bigint[]) {
  const largest = offset.reduce((m, x) => (x > m ? x : -x > m ? -x : m), 0n)
  const divisor = 1n << BigInt(Math.max(0, largest.toString(2).length - 53))
  return new Vector3(...offset.map((x) => Number(x / divisor))).normalize()
}

export function roundedSeparation(g: Geometry) {
  const { residual, offset, d } = minimum(g)
  if (residual <= 0n) return null
  const norm = offset.reduce((sum, x) => sum + (x < 0n ? -x : x), 0n)
  const gapMm = 2 ** (ratioPower(residual, d * (norm + g.rounding * d)) - g.shift)
  if (!gapMm) return null
  const axis = unitOffset(offset)
  return { status: 'separated' as const, gapMm, separatingAxis: axis.toArray() }
}

function before(g: Geometry, n: bigint, d: bigint) {
  const sample = evaluate(g, n, d)
  return sample.slope < 0n && sample.residual > 0n
}

// If the radius is smaller than position roundoff the reported center can
// already be inside the core. Locate an exterior point within 2^-56 radii
// of contact so the direction survives even for a subnormal margin.
function entryNormal(g: Geometry) {
  const d = 1n << BigInt(g.shift + 56)
  let lo = 0n,
    hi = g.limit << 56n
  while (hi - lo > 1n) {
    const mid = (lo + hi) >> 1n
    if (before(g, mid, d)) lo = mid
    else hi = mid
  }
  return unitOffset(evaluate(g, lo, d).offset)
}

function exactEntry(g: Geometry, range: number) {
  if (evaluate(g, 0n, 1n).residual <= 0n) return 0
  if (minimum(g).residual > 0n) return Infinity
  return firstDistance(range, (n, d) => before(g, n, d))
}

function outside(p: Vector3, half: Vector3) {
  return p.sub(p.clone().clamp(half.clone().negate(), half))
}

export function castRounded(
  p: Vector3,
  h: Vector3,
  v: Vector3,
  q: Vector3,
  k: Vector3,
  range: number,
  r1: number,
  r2: number,
  eps: number,
): CastContact | null {
  const start = p.clone().sub(q),
    half = h.clone().add(k),
    radius = r1 + r2
  const gap = outside(start.clone(), half).length() - radius
  let distance = 0
  let uncertain = Math.abs(gap) <= eps
  if (gap > eps) {
    if (!range) return null
    const zero = new Vector3()
    const t = boxPathEntry(start, v, zero, radius, half, range)
    if (t === undefined) {
      // Reject clear misses cheaply. An inflated hit needs the exact check.
      if (boxPathEntry(start, v, zero, radius + eps, half, range) === undefined) return null
      uncertain = true
    } else {
      distance = t
      const delta = outside(start.clone().addScaledVector(v, t), half)
      uncertain =
        t <= eps ||
        range - t <= eps ||
        -delta.dot(v) <= Math.sqrt(eps * radius) * 4 ||
        Math.abs(delta.length() - radius) > eps
    }
  }
  const tiny = radius <= eps * 32
  const exact = uncertain || tiny ? boxGeometry(p, h, v, q, k, range, r1, r2) : undefined
  if (exact) distance = exactEntry(exact, range)
  if (distance > range) return null
  if (!distance)
    return { distance: 0, initialContact: true, center: p.toArray(), point: null, normal: null }
  const at = p.clone().addScaledVector(v, distance)
  const normal =
    tiny && exact ? entryNormal(exact) : outside(start.addScaledVector(v, distance), half).normalize()
  return {
    distance,
    initialContact: false,
    center: at.toArray(),
    normal: normal.toArray(),
    point: coreWitness(at, h, q, k, r1, r2).toArray(),
  }
}
