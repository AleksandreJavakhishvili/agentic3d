import { Vector3 } from 'three'
import { alignedCore } from './exact-contact.js'
import type { CastContact, Convex } from './convex-cast.js'
import { ratioCeil, ratioPower, scaledIntegers } from './dyadic.js'

export function alignedBoxes(a: Convex, b: Convex) {
  if (!a.box && !b.box) return
  const h = alignedCore(a),
    k = alignedCore(b)
  if (h && k) return { h, k }
}

export function boxGeometry(
  p: Vector3,
  h: Vector3,
  v: Vector3,
  q: Vector3,
  k: Vector3,
  range: number,
  r1 = 0,
  r2 = 0,
) {
  const { ints, shift } = scaledIntegers([...p, ...q, ...h, ...k, ...v, range, r1, r2])
  const delta = [0, 1, 2].map((i) => ints[i] - ints[3 + i])
  const radius = [0, 1, 2].map((i) => ints[i + 6] + ints[i + 9])
  return {
    delta,
    radius,
    rate: ints.slice(12, 15),
    limit: ints[15],
    rounding: ints[16] + ints[17],
    shift,
  }
}

// Each slab supplies an entry and exit ratio with a positive denominator.
// Compare the original coordinates before subtracting centers or adding
// extents in binary64. This also preserves a single instant of tangency.
function exactInterval(p: Vector3, h: Vector3, v: Vector3, q: Vector3, k: Vector3, range: number) {
  return exactSlabs(boxGeometry(p, h, v, q, k, range))
}

export function exactSlabs(
  g: Pick<ReturnType<typeof boxGeometry>, 'delta' | 'rate' | 'radius' | 'limit' | 'shift'>,
) {
  let enter = 0n,
    speed = 1n,
    exit = g.limit,
    exitSpeed = 1n << BigInt(g.shift),
    face = -1
  for (let i = 0; i < g.delta.length; i++) {
    const delta = g.delta[i]
    const radius = g.radius[i]
    const rate = g.rate[i]
    if (!rate) {
      if (delta > radius || delta < -radius) return null
      continue
    }
    const d = rate > 0n ? rate : -rate
    const approach = rate > 0n ? -delta : delta
    const first = approach - radius,
      last = approach + radius
    if (first * speed > enter * d) {
      enter = first
      speed = d
      face = i
    }
    if (last * exitSpeed < exit * d) {
      exit = last
      exitSpeed = d
    }
    if (enter * exitSpeed > exit * speed) return null
  }
  return { distance: enter === 0n ? 0 : ratioCeil(enter, speed), face }
}

function interval(
  p: Vector3,
  h: Vector3,
  v: Vector3,
  q: Vector3,
  k: Vector3,
  range: number,
  eps: number,
) {
  let enter = 0,
    exit = range,
    face = -1
  let entryError = 0,
    exitError = 0
  for (let i = 0; i < 3; i++) {
    const delta = p.getComponent(i) - q.getComponent(i)
    const radius = h.getComponent(i) + k.getComponent(i)
    const rate = v.getComponent(i)
    if (!rate || !range) {
      const gap = Math.abs(delta) - radius
      if (gap > eps) return null
      if (gap >= -eps) return exactInterval(p, h, v, q, k, range)
      continue
    }
    const speed = Math.abs(rate)
    const approach = rate > 0 ? -delta : delta
    const first = (approach - radius) / speed,
      last = (approach + radius) / speed
    const error = eps / speed
    if (
      !Number.isFinite(error) ||
      Math.abs(first - enter) <= error + entryError ||
      Math.abs(last - exit) <= error + exitError
    )
      return exactInterval(p, h, v, q, k, range)
    if (first > enter) {
      enter = first
      entryError = error
      face = i
    }
    if (last < exit) {
      exit = last
      exitError = error
    }
    if (Math.abs(enter - exit) <= entryError + exitError) return exactInterval(p, h, v, q, k, range)
    if (enter > exit) return null
  }
  return { distance: enter, face }
}

export function castBoxes(
  p: Vector3,
  h: Vector3,
  v: Vector3,
  q: Vector3,
  k: Vector3,
  range: number,
  eps: number,
): CastContact | null {
  const span = interval(p, h, v, q, k, range, eps)
  if (!span) return null
  const { distance, face } = span
  if (face < 0)
    return { distance: 0, initialContact: true, center: p.toArray(), normal: null, point: null }
  const at = p.clone().addScaledVector(v, distance)
  const sign = -Math.sign(v.getComponent(face))
  const normal = new Vector3().setComponent(face, sign)
  const point = new Vector3()
  // Use the middle of the shared face patch on transverse axes.
  for (let i = 0; i < 3; i++) {
    const a = at.getComponent(i),
      b = q.getComponent(i),
      x = h.getComponent(i),
      y = k.getComponent(i)
    const lo = Math.max(a - x, b - y),
      hi = Math.min(a + x, b + y)
    point.setComponent(i, i === face ? b + sign * y : lo + (hi - lo) / 2)
  }
  return {
    distance,
    initialContact: false,
    center: at.toArray(),
    normal: normal.toArray(),
    point: point.toArray(),
  }
}

// Independent of entry times: project the whole segment onto box face
// normals and the cross products between motion and the three box edges.
// Work in integers until a strictly positive separating gap is established.
export function boxSeparation(
  p: Vector3,
  h: Vector3,
  v: Vector3,
  q: Vector3,
  k: Vector3,
  range: number,
) {
  const { delta, radius, rate, limit, shift } = boxGeometry(p, h, v, q, k, range)
  const scale = 1n << BigInt(shift)
  function check(n: bigint[]) {
    let start = 0n,
      span = 0n,
      travel = 0n,
      norm = 0n
    for (let i = 0; i < 3; i++) {
      const abs = n[i] < 0n ? -n[i] : n[i]
      norm += abs
      start += delta[i] * n[i]
      travel += rate[i] * n[i]
      span += radius[i] * abs
    }
    const sign = start < 0n ? -1n : 1n
    const gap = (sign * start - span) * scale + (sign * travel < 0n ? sign * travel * limit : 0n)
    if (gap <= 0n) return
    return planeGap(n, sign, gap, norm, 2 * shift)
  }
  const [x, y, z] = rate
  return (
    check([1n, 0n, 0n]) ??
    check([0n, 1n, 0n]) ??
    check([0n, 0n, 1n]) ??
    check([0n, z, -y]) ??
    check([-z, 0n, x]) ??
    check([y, -x, 0n]) ??
    null
  )
}

export function planeGap(n: bigint[], sign: bigint, gap: bigint, norm: bigint, shift: number) {
  // The L1 norm bounds Euclidean length from above, so rounding down
  // after division gives a conservative physical separation.
  const gapMm = 2 ** (ratioPower(gap, norm) - shift)
  if (!gapMm) return
  return {
    status: 'separated' as const,
    gapMm,
    separatingAxis: integerNormal(n, sign).toArray(),
  }
}

export function integerNormal(n: bigint[], sign: bigint) {
  const drop = BigInt(Math.max(0, ...n.map((x) => (x < 0n ? -x : x).toString(2).length - 53)))
  const axis = n.map((x) => Number(sign * (x < 0n ? -(-x >> drop) : x >> drop)))
  return new Vector3(...axis).normalize()
}
