import { Vector3 } from 'three'
import { planeCuts } from './contact.js'

// Refine a negative-to-positive sign change. Keep the inside endpoint
// when used for entry time so the ordinary manifold solver sees the hit.
function root(lo: number, hi: number, f: (t: number) => number) {
  for (let i = 0; i < 52; i++) {
    const mid = (lo + hi) / 2
    if (f(mid) < 0) lo = mid
    else hi = mid
  }
  return hi
}

// Relative center path p + v*t + a*t² in normalized time. Inspect each
// local minimum of squared separation in the current feature interval.
export function sphereEntry(p: Vector3, v: Vector3, a: Vector3, r: number, start = 0, end = 1) {
  const r2 = r * r
  const gap = (t: number) => {
    const x = p.x + t * (v.x + t * a.x),
      y = p.y + t * (v.y + t * a.y),
      z = p.z + t * (v.z + t * a.z)
    return r2 - (x * x + y * y + z * z)
  }
  if (gap(start) >= 0) return start
  const c0 = p.dot(v),
    c1 = v.lengthSq() + 2 * p.dot(a),
    c2 = 3 * v.dot(a),
    c3 = 2 * a.lengthSq()
  if (c3 === 0) {
    if (c0 + c1 * start >= 0) return
    const closest = -c0 / c1
    const clearance = gap(closest)
    if (clearance >= 0) {
      const time = closest - Math.sqrt(clearance / c1)
      if (time <= end) return Math.max(start, time)
    }
    if (gap(end) >= 0) return end
    return
  }
  // Half the derivative is cubic. Its two stationary points partition
  // [0,1] into monotone intervals, so no temporal sample grid is needed.
  const slope = (t: number) => c0 + t * (c1 + t * (c2 + t * c3))
  const cuts = [end]
  const disc = c2 * c2 - 3 * c3 * c1
  if (disc > 0) {
    const q = -c2 - (c2 < 0 ? -1 : 1) * Math.sqrt(disc)
    for (const t of [q / (3 * c3), c1 / q]) if (t > start && t < end) cuts.push(t)
    cuts.sort((x, y) => x - y)
  }
  let lo = start
  for (const hi of cuts) {
    if (slope(lo) < 0 && slope(hi) >= 0) {
      const min = root(lo, hi, slope)
      if (gap(min) >= 0) return root(start, min, gap)
    }
    lo = hi
  }
  if (gap(end) >= 0) return root(start, end, gap)
}

// Crossing a box face plane changes the feature nearest to the center.
// Inside each interval, clamping a coordinate either cancels its entire
// polynomial or subtracts a constant. The residual is another sphere path.
const axes = ['x', 'y', 'z'] as const
export function boxEntry(p: Vector3, v: Vector3, a: Vector3, r: number, half: Vector3, entry = false) {
  let startDist = 0,
    endDist = 0
  for (const k of axes) {
    startDist += Math.max(0, Math.abs(p[k]) - half[k]) ** 2
    endDist += Math.max(0, Math.abs(p[k] + v[k] + a[k]) - half[k]) ** 2
  }
  const tolerance = (r + 1e-8) ** 2
  if (startDist <= tolerance || (!entry && endDist <= tolerance)) return
  if (startDist > (r + v.length() + a.length()) ** 2) return
  return boxPathEntry(p, v, a, r, half)
}

// Callers handle initial overlap and endpoint policy before solving the path.
export function boxPathEntry(p: Vector3, v: Vector3, a: Vector3, r: number, half: Vector3, limit = 1) {
  // When only one coordinate changes, the other two offsets stay fixed.
  // Until entry, only the near face can contribute along the moving axis.
  if (!a.x && !a.y && !a.z && Number(!!v.x) + Number(!!v.y) + Number(!!v.z) === 1) {
    const axis = v.x ? 'x' : v.y ? 'y' : 'z'
    const approach = v[axis] > 0 ? -p[axis] : p[axis]
    if (approach <= half[axis]) return
    const delta = p.clone().sub(p.clone().clamp(half.clone().negate(), half))
    return sphereEntry(delta, v, a, r, 0, limit)
  }
  const cuts = [0, limit]
  for (const k of axes) {
    planeCuts(cuts, p[k] - half[k], v[k], a[k], limit)
    planeCuts(cuts, p[k] + half[k], v[k], a[k], limit)
  }
  cuts.sort((x, y) => x - y)
  const offset = new Vector3(),
    speed = new Vector3(),
    curve = new Vector3()
  for (let i = 1; i < cuts.length; i++) {
    const start = cuts[i - 1],
      end = cuts[i]
    if (start === end) continue
    const t = (start + end) / 2
    for (const k of axes) {
      const coord = p[k] + t * (v[k] + t * a[k])
      if (Math.abs(coord) <= half[k]) {
        offset[k] = speed[k] = curve[k] = 0
      } else {
        offset[k] = p[k] - Math.sign(coord) * half[k]
        speed[k] = v[k]
        curve[k] = a[k]
      }
    }
    const hit = sphereEntry(offset, speed, curve, r, start, end)
    if (hit !== undefined) return hit
  }
}
