import { Vector3 } from 'three'
import { collisionOwners } from './collision-owners.js'
import { fixedBatch, embeddedRigid } from './rigid-runtime.js'
import { contact } from './pair-contact.js'
import type { Body } from './native.js'
import type { Manifold } from './contact.js'

const header = 10,
  stride = 21,
  record = 56
function readPoints(row: Float64Array, start: number, count: number) {
  const points: Vector3[] = []
  for (let i = 0; i < count; i++) points.push(new Vector3().fromArray(row, start + 3 * i))
  return points
}
type Stats = { sweepPasses: number; directPasses: number; pairChecks: number; narrowPhaseTests: number }
type Visit = (
  a: Body,
  b: Body,
  key: number,
  hit: Manifold,
  first: boolean,
  threshold: number,
  correction: number,
) => void

// The kernel predicts translations in order. Replay each record before
// constructing the next constraint so its lever arms see the same poses.
export function contactPass(
  fixed: Body[],
  moving: Body[],
  excluded?: ReadonlyMap<string, ReadonlySet<string>>,
  module = embeddedRigid(),
) {
  const bodies = [...fixed, ...moving],
    n = bodies.length
  const { owners, links } = collisionOwners(bodies, excluded)
  const sweep = n >= 64 && moving.length >= 16
  const resolvedAt = header + stride * n + links.length + (sweep ? 32 * moving.length : 0)
  const pageSize = Math.max(1, Math.min(64, moving.length * 4))
  function allocate(cap: number) {
    const batch = fixedBatch('contacts_v1', resolvedAt + cap + record * pageSize, module)
    const row = batch.packet
    row.set([fixed.length, n, links.length])
    row.set(links, header + n * stride)
    bodies.forEach((b, i) => {
      const at = header + i * stride
      const { config, half, assembly, owner, contactMesh } = b.instance
      half.toArray(row, at + 7)
      row[at + 10] = contactMesh ? 3 : b.radius ? 1 : b.cylinder ? 2 : 0
      row[at + 11] = owners.get(owner)!
      row[at + 13] = b.invMass
      row[at + 18] = assembly || config.restitutionCurve ? -1 : config.restitution
      row[at + 19] = b.radius
    })
    return batch
  }
  let capacity = moving.length * 2
  let batch: ReturnType<typeof fixedBatch> | undefined
  function run(
    h: number,
    gravityThreshold: number,
    externalLoads: boolean,
    supportGap: number,
    resolved: Set<number>,
    stats: Stats,
    visit: Visit,
  ) {
    if (!moving.length || n < 2) {
      stats.directPasses++
      return
    }
    const fresh = resolved.size === 0 || resolved.size > capacity
    if (resolved.size > capacity) {
      capacity = resolved.size * 2
      batch = undefined
    }
    const kernel = (batch ??= allocate(capacity))
    const p = kernel.packet
    p[3] = supportGap
    p[4] = h
    p[5] = -1
    p[9] = resolved.size
    let next = resolvedAt
    for (const key of resolved) p[next++] = key
    const output = resolvedAt + resolved.size
    for (let i = 0; i < n; i++) {
      const b = bodies[i],
        at = header + i * stride
      if (!fresh) {
        // Projection may have moved the carrier between passes. Geometry,
        // motion and layer data only change at a substep boundary.
        if (excluded || b.instance.assembly) {
          b.position.toArray(p, at)
          b.orientation.toArray(p, at + 3)
        }
        continue
      }
      b.position.toArray(p, at)
      b.orientation.toArray(p, at + 3)
      p[at + 12] = b.groups
      b.travel.toArray(p, at + 14)
      p[at + 17] = externalLoads ? 2 * h * b.acceleration.length() : gravityThreshold
      p[at + 20] = b.enabled ? b.bound : -1
    }
    let start = true
    for (;;) {
      const count = kernel.run()
      if (count < 0) throw Error('Invalid discrete collision pass')
      const row = kernel.packet
      if (start) {
        if (row[6] < 0) stats.directPasses++
        else stats.sweepPasses++
        start = false
      }
      stats.pairChecks += row[7]
      stats.narrowPhaseTests += row[8]
      for (let k = 0; k < count; k++) {
        const at = output + k * record,
          i = row[at],
          j = row[at + 1],
          points = row[at + 2],
          correction = row[at + 3]
        const a = bodies[i],
          b = bodies[j],
          key = i * n + j,
          first = !resolved.has(key)
        const hit =
          points < 0
            ? contact(a, b, first, supportGap)
            : {
                n: new Vector3().fromArray(row, at + 4),
                overlap: row[at + 7],
                points: readPoints(row, at + 8, points),
              }
        if (!hit) continue
        const threshold = Math.max(row[header + i * stride + 17], row[header + j * stride + 17])
        visit(a, b, key, hit, first, threshold, correction)
        if (first) resolved.add(key)
        if (correction < 0) {
          // Mesh, curve and compound callbacks end a page. Refresh the
          // translated siblings before resuming the original candidate list.
          if (a.instance.assembly || b.instance.assembly) {
            for (let t = fixed.length; t < n; t++) bodies[t].position.toArray(row, header + t * stride)
          } else {
            a.position.toArray(row, header + i * stride)
            b.position.toArray(row, header + j * stride)
          }
        }
      }
      if (row[5] < 0) break
    }
  }
  run.execution = sweep ? (module ? ('rust-wasm' as const) : ('rust-node' as const)) : undefined
  return run
}
