import { Vector3 } from 'three'
import type { Body } from './native.js'
import { canCollide } from './layers.js'
import { makeSweep } from './broadphase.js'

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

// Relative center path p + v*t + a*t² in normalized time. The endpoints
// are separated. Inspect each local minimum of squared separation.
export function sphereEntry(p: Vector3, v: Vector3, a: Vector3, r: number) {
  const r2 = r * r
  const gap = (t: number) => {
    const x = p.x + t * (v.x + t * a.x),
      y = p.y + t * (v.y + t * a.y),
      z = p.z + t * (v.z + t * a.z)
    return r2 - (x * x + y * y + z * z)
  }
  if (gap(0) >= 0 || gap(1) >= 0) return
  const c0 = p.dot(v),
    c1 = v.lengthSq() + 2 * p.dot(a),
    c2 = 3 * v.dot(a),
    c3 = 2 * a.lengthSq()
  if (c3 === 0) {
    if (c0 >= 0 || c0 + c1 <= 0) return
    const closest = -c0 / c1
    if (gap(closest) >= 0) return root(0, closest, gap)
    return
  }
  // Half the derivative is cubic. Its two stationary points partition
  // [0,1] into monotone intervals, so no temporal sample grid is needed.
  const slope = (t: number) => c0 + t * (c1 + t * (c2 + t * c3))
  const cuts = [1]
  const disc = c2 * c2 - 3 * c3 * c1
  if (disc > 0) {
    const q = -c2 - (c2 < 0 ? -1 : 1) * Math.sqrt(disc)
    for (const t of [q / (3 * c3), c1 / q]) if (t > 0 && t < 1) cuts.push(t)
    cuts.sort((x, y) => x - y)
  }
  let lo = 0
  for (const hi of cuts) {
    if (slope(lo) < 0 && slope(hi) >= 0) {
      const min = root(lo, hi, slope)
      if (gap(min) >= 0) return root(0, min, gap)
    }
    lo = hi
  }
}

function path(body: Body) {
  return {
    body,
    position: body.position,
    enabled: body.enabled,
    bound: body.radius,
    v: new Vector3(),
    a: new Vector3(),
    ccd: body.instance.config.type === 'dynamic' && body.instance.config.ccd,
  }
}
type Path = ReturnType<typeof path>

export type SweepSample = { p: number[]; v: number[]; a: number[]; radius: number; fraction: number }
export type SweepHit = { first: Body; second: Body; sample: SweepSample }

// Reuse the rigid broad phase with bounds expanded by maximum travel.
// Only spherical centers following affine or ballistic paths qualify.
export function sphereCrossings(fixed: Body[], moving: Body[]) {
  const movers = moving.filter((b) => b.radius).map(path)
  const supports = fixed
    .filter((b) => b.radius && (!b.instance.drive || !b.instance.center.lengthSq()))
    .map(path)
  if (!movers.some((p) => p.ccd) || movers.length + supports.length < 2) return
  const sweep = makeSweep(supports, movers)
  const paths = [...supports, ...movers]
  const p = new Vector3(),
    v = new Vector3(),
    a = new Vector3()
  return (
    h: number,
    driveDelta: (body: Body, out: Vector3) => void,
    observe?: (hit: SweepHit) => void,
  ) => {
    for (const row of paths) {
      const b = row.body
      row.enabled = b.enabled
      if (!b.enabled) continue
      if (b.invMass) {
        row.v.copy(b.velocity).multiplyScalar(h)
        row.a.copy(b.acceleration).multiplyScalar(0.5 * h * h)
      } else if (b.instance.drive) driveDelta(b, row.v)
      row.bound = b.radius + row.v.length() + row.a.length()
    }
    let first = 1
    function check(x: Path, y: Path) {
      if (!y.enabled || (!x.ccd && !y.ccd)) return
      const distance = x.position.distanceToSquared(y.position)
      const radius = x.body.radius + y.body.radius
      if (distance <= (radius + 1e-8) ** 2 || distance > (x.bound + y.bound + 1e-8) ** 2) return
      if (!canCollide(x.body.groups, y.body.groups)) return
      p.subVectors(x.position, y.position)
      v.subVectors(x.v, y.v)
      a.subVectors(x.a, y.a)
      // Keep existing end-of-step contacts on the original solve path.
      const dx = p.x + v.x + a.x,
        dy = p.y + v.y + a.y,
        dz = p.z + v.z + a.z
      if (dx * dx + dy * dy + dz * dz <= (radius + 1e-8) ** 2) return
      const t = sphereEntry(p, v, a, radius)
      if (t !== undefined && t < first) {
        first = t
        observe?.({
          first: x.body,
          second: y.body,
          sample: { p: p.toArray(), v: v.toArray(), a: a.toArray(), radius, fraction: t },
        })
      }
    }
    const candidates = sweep?.()
    for (let i = 0; i < movers.length; i++) {
      const x = movers[i]
      if (!x.enabled) continue
      if (candidates) {
        for (const j of candidates[i]) check(x, paths[j])
      } else {
        for (const y of supports) check(x, y)
        for (let j = i + 1; j < movers.length; j++) check(x, movers[j])
      }
    }
    return first
  }
}
