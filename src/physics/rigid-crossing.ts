import { arcEntry, rotationBounds } from './arc-crossing.js'
import { cylinderCrossing, changesOrientation } from './cylinder-crossing.js'
import { boxPairEntry } from './box-contact.js'
import { planeCuts } from './contact.js'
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
    const closest = Math.min(end, -c0 / c1)
    if (gap(closest) >= 0) return root(start, closest, gap)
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
  const cuts = [0, 1]
  for (const k of axes) {
    planeCuts(cuts, p[k] - half[k], v[k], a[k])
    planeCuts(cuts, p[k] + half[k], v[k], a[k])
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

function path(body: Body, root: Body) {
  return {
    body,
    root,
    pivot:
      body.instance.assembly?.offset.length() ??
      (body.instance.drive ? body.instance.center.length() : 0),
    position: body.position,
    enabled: body.enabled,
    bound: body.bound,
    arc: 0,
    axisSpeed: 0,
    axisCurvature: 0,
    curvature: 0,
    v: new Vector3(),
    a: new Vector3(),
    ccd: body.instance.config.type === 'dynamic' && body.instance.config.ccd,
  }
}
type Path = ReturnType<typeof path>

export type SweepSample = { p: number[]; v: number[]; a: number[]; radius: number; fraction: number }
export type SweepHit = { first: Body; second: Body; sample: SweepSample }

// Reuse the rigid broad phase with bounds expanded by maximum travel.
export function rigidCrossings(
  fixed: Body[],
  moving: Body[],
  carrier: (b: Body) => Body,
  excluded?: (a: Body, b: Body) => boolean | undefined,
  entry = false,
) {
  const movers = moving.map((b) => path(b, carrier(b)))
  const supports = fixed.map((b) => path(b, b))
  if (!movers.some((p) => p.ccd) || movers.length + supports.length < 2) return
  const sweep = makeSweep(supports, movers)
  const paths = [...supports, ...movers]
  const p = new Vector3(),
    v = new Vector3(),
    a = new Vector3()
  return (h: number, poseAt: (body: Body, u: number) => Body, observe: boolean) => {
    for (const row of paths) {
      const b = row.body
      row.enabled = b.enabled
      if (!row.enabled) continue
      // A world reset replaces the body's position vector. Refresh the
      // broad-phase row before projecting the next segment.
      row.position = b.position
      const tilting = changesOrientation(b)
      const rotating = tilting || !!(b.instance.drive && row.pivot && b.spin.lengthSq())
      const bounds = rotating ? rotationBounds(row.root, h) : undefined
      row.arc = bounds?.speed ?? 0
      row.axisSpeed = tilting ? row.arc : 0
      row.axisCurvature = tilting ? bounds!.curvature : 0
      if (b.invMass) {
        row.v.copy(row.root.velocity).multiplyScalar(h)
        row.a.copy(row.root.acceleration).multiplyScalar(0.5 * h * h)
      } else if (b.instance.drive) {
        row.v.subVectors(poseAt(b, 1).position, b.position)
      }
      row.bound = b.bound + row.v.length() + row.a.length() + Math.min(2, row.arc) * row.pivot
      row.curvature =
        2 * row.a.length() + (bounds?.curvature ?? 0) * (row.pivot + (b.radius ? 0 : b.bound))
    }
    let first = 1,
      counter: 'sphereSplits' | 'boxSplits' | 'cylinderSplits' = 'sphereSplits'
    let witness: SweepHit | undefined
    function check(x: Path, y: Path) {
      if (x.body.instance.owner === y.body.instance.owner || !y.enabled || (!x.ccd && !y.ccd)) return
      const distance = x.position.distanceToSquared(y.position)
      const radius = x.body.radius + y.body.radius
      if (distance <= (radius + 1e-8) ** 2 || distance > (x.bound + y.bound + 1e-8) ** 2) return
      if (excluded?.(x.body, y.body) || !canCollide(x.body.groups, y.body.groups)) return
      p.subVectors(x.position, y.position)
      v.subVectors(x.v, y.v)
      a.subVectors(x.a, y.a)
      if (x.arc || y.arc || !x.body.radius || !y.body.radius) {
        const box = x.body.radius ? y.body : x.body
        let t: number | undefined
        const cylinder = x.body.cylinder || y.body.cylinder
        if (x.arc || y.arc) {
          t = arcEntry(
            x.body,
            y.body,
            x.curvature + y.curvature,
            poseAt,
            x.axisSpeed + y.axisSpeed,
            x.axisCurvature + y.axisCurvature,
            entry,
          )
        } else if (cylinder) {
          t = x.body.cylinder
            ? cylinderCrossing(x.body, y.body, p, v, a, entry)
            : cylinderCrossing(y.body, x.body, p, v, a, entry)
        } else if (!radius) {
          t = boxPairEntry(x.body, y.body, v, a, entry)
        } else {
          // Reflection through the box center preserves distance in either ordering.
          t = boxEntry(
            p.applyQuaternion(box.inverse),
            v.applyQuaternion(box.inverse),
            a.applyQuaternion(box.inverse),
            radius,
            box.instance.half,
            entry,
          )
        }
        if (t !== undefined && t < first) {
          first = t
          counter = radius ? 'sphereSplits' : cylinder ? 'cylinderSplits' : 'boxSplits'
          witness = undefined
        }
        return
      }
      // Keep existing end-of-step contacts on the original solve path.
      const dx = p.x + v.x + a.x,
        dy = p.y + v.y + a.y,
        dz = p.z + v.z + a.z
      if (!entry && dx * dx + dy * dy + dz * dz <= (radius + 1e-8) ** 2) return
      const t = sphereEntry(p, v, a, radius)
      if (t !== undefined && t < first) {
        first = t
        counter = 'sphereSplits'
        if (observe)
          witness = {
            first: x.body,
            second: y.body,
            sample: { p: p.toArray(), v: v.toArray(), a: a.toArray(), radius, fraction: t },
          }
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
    if (first < 1) return { fraction: first, counter, witness }
  }
}
