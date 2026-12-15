import { meshEntry, meshArcEntry } from './mesh-contact.js'
import { arcEntry, rotationBounds } from './arc-crossing.js'
import { cylinderCrossing, changesOrientation } from './cylinder-crossing.js'
import { boxPairEntry } from './box-contact.js'
import { boxEntry, sphereEntry } from './crossing-path.js'
export { boxEntry, sphereEntry } from './crossing-path.js'
import { Vector3 } from 'three'
import type { Body } from './native.js'
import { canCollide } from './layers.js'
import { makeSweep } from './broadphase.js'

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
      if (distance > (x.bound + y.bound + 1e-8) ** 2) return
      if (excluded?.(x.body, y.body) || !canCollide(x.body.groups, y.body.groups)) return
      // A mesh proxy bounds the surface but cannot establish initial overlap.
      if (x.body.instance.contactMesh || y.body.instance.contactMesh) {
        const [mesh, moving] = x.body.instance.contactMesh ? [x, y] : [y, x]
        // Axial spin changes the orientation of the faceted mesh-contact prism.
        const b = moving.body
        const axial = !moving.arc && b.cylinder && b.spin.lengthSq()
        const t =
          moving.arc || axial || mesh.arc
            ? meshArcEntry(
                mesh.body,
                b,
                // The local triangle index is at the initial mesh pose.
                // Enlarge the query for center motion and vertex rotation.
                moving.bound + (mesh.bound - mesh.body.bound) + Math.min(2, mesh.arc) * mesh.body.bound,
                moving.curvature +
                  mesh.curvature +
                  (axial ? rotationBounds(moving.root, h).curvature * b.bound : 0),
                poseAt,
              )
            : meshEntry(mesh.body, b, v.subVectors(moving.v, mesh.v), moving.a)
        if (t !== undefined && t < first) {
          first = t
          counter = b.radius ? 'sphereSplits' : b.cylinder ? 'cylinderSplits' : 'boxSplits'
          witness = undefined
        }
        return
      }
      if (distance <= (radius + 1e-8) ** 2) return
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
        for (let k = candidates[i]; k < candidates[i + 1]; k++) check(x, paths[candidates[k]])
      } else {
        for (const y of supports) check(x, y)
        for (let j = i + 1; j < movers.length; j++) check(x, movers[j])
      }
    }
    if (first < 1) return { fraction: first, counter, witness }
  }
}
