import { collisionOwners } from './collision-owners.js'
import { meshEntry, meshArcEntry } from './mesh-contact.js'
import { arcEntry } from './arc-crossing.js'
import { rotationBatch } from './motion.js'
import { changesOrientation } from './cylinder-crossing.js'
import { fixedBatch } from './rigid-runtime.js'
export { boxEntry, sphereEntry } from './crossing-path.js'
import { Vector3 } from 'three'
import type { Body } from './native.js'

// Bit layout shared with crossing/world.rs.
const CCD = 1,
  MESH = 2,
  ARC = 4,
  CYLINDER = 8

function path(body: Body, root: Body) {
  return {
    body,
    root,
    pivot:
      body.instance.assembly?.offset.length() ??
      (body.instance.drive ? body.instance.center.length() : 0),
    stationary: !body.invMass && !body.instance.drive && !body.instance.assembly,
    bound: body.bound,
    tilting: false,
    rotating: false,
    axial: false,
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
  excluded?: ReadonlyMap<string, ReadonlySet<string>>,
  entry = false,
) {
  const movers = moving.map((b) => path(b, carrier(b)))
  const supports = fixed.map((b) => path(b, b))
  if (!movers.some((p) => p.ccd) || movers.length + supports.length < 2) return
  const paths = [...supports, ...movers]
  const n = paths.length
  const rotations = rotationBatch(n)
  const hasMesh = paths.some((p) => p.body.instance.contactMesh)
  const { owners, links } = collisionOwners(
    paths.map((p) => p.body),
    excluded,
  )
  // Immutable geometry and joint exclusions remain resident across queries.
  const stride = 21,
    header = 7,
    output = header + n * stride + links.length
  const batch = fixedBatch('earliest_v2', output + 32 * moving.length)
  batch.packet.set([fixed.length, n, Number(entry), links.length])
  batch.packet.set(links, output - links.length)
  paths.forEach(({ body, ccd }, i) => {
    const at = header + i * stride
    body.instance.half.toArray(batch.packet, at + 7)
    body.position.toArray(batch.packet, at)
    body.orientation.toArray(batch.packet, at + 3)
    batch.packet[at + 19] =
      (ccd ? CCD : 0) | (body.instance.contactMesh ? MESH : 0) | (body.cylinder ? CYLINDER : 0)
    batch.packet[at + 16] = body.radius
    batch.packet[at + 17] = owners.get(body.instance.owner)!
  })
  const v = new Vector3(),
    a = new Vector3()
  return (h: number, poseAt: (body: Body, u: number) => Body, observe: boolean) => {
    rotations.reset()
    for (const row of paths) {
      const b = row.body
      if (row.stationary || !b.enabled) continue
      row.tilting = changesOrientation(b)
      row.rotating = row.tilting || !!(b.instance.drive && row.pivot && b.spin.lengthSq())
      row.axial = !!(
        hasMesh &&
        b.cylinder &&
        b.spin.lengthSq() &&
        (!entry || b.spin.length() * h * b.bound >= 1e-10)
      )
      if (row.rotating || row.axial) rotations.include(row.root)
    }
    rotations.run(h)
    const packet = batch.packet
    for (let i = 0; i < n; i++) {
      const row = paths[i],
        b = row.body,
        at = header + i * stride
      if (!b.enabled) {
        packet[at + 20] = -1
        continue
      }
      packet[at + 18] = b.groups
      // Fixed, undriven bodies retain their authored pose even across reset.
      if (row.stationary) {
        packet[at + 20] = b.bound
        continue
      }
      const { tilting, rotating } = row
      const angularCurvature = rotating ? rotations.curvature(row.root) : 0
      row.arc = rotating ? rotations.speed(row.root) : 0
      // Roundoff spin after a symmetric impact can otherwise force an arc
      // sweep even when the entire surface moves far less than contact slop.
      if (entry && row.arc * (b.bound + row.pivot) < 1e-10) row.arc = 0
      row.axisSpeed = tilting ? row.arc : 0
      row.axisCurvature = tilting ? angularCurvature : 0
      if (b.invMass) {
        row.v.copy(row.root.velocity).multiplyScalar(h)
        row.a.copy(row.root.acceleration).multiplyScalar(0.5 * h * h)
      } else if (b.instance.drive) {
        row.v.subVectors(poseAt(b, 1).position, b.position)
      }
      row.bound = b.bound + row.v.length() + row.a.length() + Math.min(2, row.arc) * row.pivot
      row.curvature = 2 * row.a.length() + angularCurvature * (row.pivot + (b.radius ? 0 : b.bound))
      b.position.toArray(packet, at)
      b.orientation.toArray(packet, at + 3)
      row.v.toArray(packet, at + 10)
      row.a.toArray(packet, at + 13)
      packet[at + 19] = (packet[at + 19] & ~ARC) | (row.arc ? ARC : 0)
      packet[at + 20] = row.bound
    }
    let departure = false
    let first = 1,
      best = -1
    let counter: 'sphereSplits' | 'boxSplits' | 'cylinderSplits' = 'sphereSplits'
    // Rust returns the best translating pair on each page. Restore global
    // fixed-first ordering on ties with deferred or earlier-page hits.
    function select(key: number, t: number | undefined, kind: typeof counter, leaving = false) {
      if (t !== undefined && (t < first || (t === first && key < best))) {
        first = t
        best = key
        counter = kind
        departure = leaving
      }
    }
    function deferred(key: number, x: Path, y: Path) {
      // A mesh proxy bounds the surface but cannot establish initial overlap.
      if (x.body.instance.contactMesh || y.body.instance.contactMesh) {
        const [mesh, moving] = x.body.instance.contactMesh ? [x, y] : [y, x]
        // Axial spin changes the orientation of the faceted mesh-contact prism.
        const b = moving.body
        const axial = !moving.arc && moving.axial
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
                  (axial ? rotations.curvature(moving.root) * b.bound : 0),
                poseAt,
                entry,
              )
            : meshEntry(mesh.body, b, v.subVectors(moving.v, mesh.v), moving.a, entry)
        select(key, t, b.radius ? 'sphereSplits' : b.cylinder ? 'cylinderSplits' : 'boxSplits')
        return
      }
      const t = arcEntry(
        x.body,
        y.body,
        x.curvature + y.curvature,
        poseAt,
        x.axisSpeed + y.axisSpeed,
        x.axisCurvature + y.axisCurvature,
        entry,
      )
      select(key, t, kind(x, y))
    }
    function kind(x: Path, y: Path) {
      return x.body.radius || y.body.radius
        ? 'sphereSplits'
        : x.body.cylinder || y.body.cylinder
          ? 'cylinderSplits'
          : 'boxSplits'
    }
    packet[4] = 0
    let next: number
    do {
      const count = batch.run()
      if (count === -2)
        throw Error('Cylinder crossing did not converge. Reduce dt or increase substeps.')
      if (count < 0) throw Error('Invalid rigid crossing batch')
      // Rust can grow its scratch space on the first large WebAssembly pass.
      const result = batch.packet
      next = result[4]
      const leaving = result[6] <= -2
      const key = leaving ? -2 - result[6] : result[6]
      if (key >= 0) select(key, result[5], kind(paths[Math.floor(key / n)], paths[key % n]), leaving)
      for (let k = 0; k < count; k++) {
        const pair = result[output + k]
        deferred(pair, paths[Math.floor(pair / n)], paths[pair % n])
      }
    } while (next)
    if (best < 0) return
    let witness: SweepHit | undefined
    if (observe && !departure) {
      const x = paths[Math.floor(best / n)],
        y = paths[best % n]
      if (
        !x.arc &&
        !y.arc &&
        x.body.radius &&
        y.body.radius &&
        !x.body.instance.contactMesh &&
        !y.body.instance.contactMesh
      ) {
        witness = {
          first: x.body,
          second: y.body,
          sample: {
            p: x.body.position.clone().sub(y.body.position).toArray(),
            v: v.subVectors(x.v, y.v).toArray(),
            a: a.subVectors(x.a, y.a).toArray(),
            radius: x.body.radius + y.body.radius,
            fraction: first,
          },
        }
      }
    }
    return { fraction: first, counter, witness }
  }
}
