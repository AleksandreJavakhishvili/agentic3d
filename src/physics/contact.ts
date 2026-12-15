import { type Quaternion, Vector3 } from 'three'

export type Shape = { position: Vector3; orientation: Quaternion; instance: { half: Vector3 } }
export type Manifold = { n: Vector3; overlap: number; points: Vector3[] }

export function axesOf(rotation: Quaternion) {
  return [0, 1, 2].map((i) => new Vector3().setComponent(i, 1).applyQuaternion(rotation))
}

export function corners(center: Vector3, u: Vector3, v: Vector3) {
  return [
    center.clone().sub(u).sub(v),
    center.clone().add(u).sub(v),
    center.clone().add(u).add(v),
    center.clone().sub(u).add(v),
  ]
}

// Clip a polygon, segment or point against dot(vertex, axis) <= limit.
export function clip(vertices: Vector3[], axis: Vector3, limit: number, tolerance = 0) {
  const result: Vector3[] = []
  let prev = vertices.at(-1)
  if (!prev) return result
  let a = prev.dot(axis) - limit
  for (const p of vertices) {
    const b = p.dot(axis) - limit
    if (a > tolerance !== b > tolerance)
      result.push(prev.clone().lerp(p, Math.max(0, Math.min(1, a / (a - b)))))
    if (b <= tolerance) result.push(p)
    prev = p
    a = b
  }
  return result
}

// Keep widely separated supports, merging duplicate clipping intersections.
export function spread(poly: Vector3[], eps: number) {
  const result: Vector3[] = []
  const distances = poly.map(() => Infinity)
  while (result.length < 4) {
    let best = eps * eps,
      index = -1
    for (let i = 0; i < poly.length; i++) {
      const last = result.at(-1)
      if (last) distances[i] = Math.min(distances[i], poly[i].distanceToSquared(last))
      if (distances[i] > best) {
        best = distances[i]
        index = i
      }
    }
    if (index < 0) break
    result.push(poly[index])
  }
  return result
}

// Select the extremal cap, edge or side of a regular prism with unit rim
// vectors. Preserve cyclic ordering for the subsequent half-space clips.
export function prismSupport(
  rim: Vector3[],
  axis: Vector3,
  radius: number,
  halfHeight: number,
  n: Vector3,
  eps: number,
) {
  let max = -Infinity
  for (const p of rim) max = Math.max(max, p.dot(n))
  const support = rim.filter((p) => (max - p.dot(n)) * radius <= eps)
  const h = n.dot(axis) < 0 ? -halfHeight : halfHeight
  const cap = (offset: number) =>
    support.map((p) => p.clone().multiplyScalar(radius).addScaledVector(axis, offset))
  const poly = cap(h)
  if (Math.abs(n.dot(axis) * h) <= eps) poly.push(...cap(-h).reverse())
  return poly
}

// Append the interior times at which p + vt + at² crosses zero.
export function planeCuts(cuts: number[], p: number, v: number, a: number, limit = 1) {
  function add(t: number) {
    if (t > 0 && t < limit) cuts.push(t)
  }
  if (!a) {
    if (v) add(-p / v)
    return
  }
  const d = v * v - 4 * a * p
  if (d < 0) return
  // A tangent can coincide with the midpoint used to classify the interval.
  if (d === 0) {
    add(-v / (2 * a))
    return
  }
  const q = -0.5 * (v + (v < 0 ? -1 : 1) * Math.sqrt(d))
  add(q / a)
  add(p / q)
}

// Fixed orientations keep every separating axis constant. Intersect
// projected overlap times as axes arrive, bailing out on an empty set.
// Most paths are linear and need only one pair of bounds. A parabolic
// path may leave and re-enter the same slab, or just touch its boundary.
export function sweptAxes(
  delta: Vector3,
  velocity: Vector3,
  curve: Vector3,
  tolerance: number,
  visit: (test: (axis: Vector3, extent: number, center?: number) => boolean) => boolean,
  entry = false,
) {
  let startInside = true,
    endInside = true
  let lo = 0,
    hi = 1
  let spans: [number, number][] | undefined
  const cuts: number[] = []
  const possible = visit((axis, extent, center = 0) => {
    // A triangle projection can be asymmetric about the local origin.
    const p = delta.dot(axis) - center,
      v = velocity.dot(axis),
      a = curve.dot(axis)
    if (Math.abs(p) > extent + tolerance) startInside = false
    if (Math.abs(p + v + a) > extent + tolerance) endInside = false
    if (Math.abs(p) + Math.abs(v) + Math.abs(a) <= extent) return true
    if (Math.abs(p) > extent + Math.abs(v) + Math.abs(a) + tolerance) return false
    if (!a && !spans) {
      if (!v) return Math.abs(p) <= extent + tolerance / 2
      const edge = v > 0 ? extent : -extent
      lo = Math.max(lo, (-edge - p) / v)
      hi = Math.min(hi, (edge - p) / v)
      return lo <= hi
    }
    cuts.length = 0
    planeCuts(cuts, p - extent, v, a)
    planeCuts(cuts, p + extent, v, a)
    cuts.sort((x, y) => x - y)
    const next: [number, number][] = []
    // Classify open intervals against the true extent. Applying contact
    // slop at a midpoint can swallow a shallow tangent's outside span.
    const inside = (t: number, slack = 0) => Math.abs(p + t * (v + t * a)) <= extent + slack
    function include(left: number, right: number) {
      const last = next[next.length - 1]
      if (last && last[1] === left) last[1] = right
      else next.push([left, right])
    }
    for (const [left, right] of spans ?? [[lo, hi]]) {
      let begin = left
      if (inside(begin, tolerance / 2)) include(begin, begin)
      for (const t of cuts) {
        if (t <= begin || t >= right) continue
        if (inside((begin + t) / 2)) include(begin, t)
        else include(t, t)
        begin = t
      }
      if (inside((begin + right) / 2)) include(begin, right)
      else if (inside(right, tolerance / 2)) include(right, right)
    }
    spans = next
    return next.length > 0
  })
  if (!possible || startInside || (!entry && endInside)) return
  const t = spans ? spans[0][0] : lo
  if (t > 0 && t < 1) return t
}
