import { Vector3 } from 'three'
import { collisionOwners } from './collision-owners.js'
import { fixedBatch, embeddedRigid } from './rigid-runtime.js'
import { contact } from './pair-contact.js'
import type { Body } from './native.js'
import type { Manifold } from './contact.js'

const header = 12,
  stride = 23,
  material = 8 + 3 * 16,
  record = material + 3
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
  elastic: boolean,
  friction: number,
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
  const materialAt = header + stride * n + links.length
  const materials: number[] = []
  const siblings = bodies.map((_, i) => i)
  const roots = new Map<number, number>()
  const laws = bodies.map(({ instance: { assembly, config } }, i) => {
    if (assembly) {
      const root = roots.get(assembly.root)
      if (root === undefined) roots.set(assembly.root, i)
      else {
        siblings[i] = siblings[root]
        siblings[root] = i
      }
    }
    if (!config.restitutionCurve) return config.restitution
    if (config.restitutionCurve.every((p) => p.restitution === 0)) return 0
    const code = -1 - materials.length
    materials.push(config.restitutionCurve.length)
    for (const point of config.restitutionCurve) materials.push(point.speedMmS, point.restitution)
    return code
  })
  const resolvedAt = materialAt + materials.length + (sweep ? 32 * moving.length : 0)
  const pageSize = Math.max(1, Math.min(64, moving.length * 4))
  // Collect point velocities before relaxation. The material lookup table is
  // immutable for this world, including when the collision page grows.
  type Target = { approach: number; target: number; sustained: boolean }
  const pending: Target[] = []
  const offset = 2 + materials.length
  let targets: ReturnType<typeof fixedBatch> | undefined
  function flush() {
    if (!pending.length) return
    const kernel = targets!
    kernel.packet[1] = pending.length
    if (kernel.run() !== pending.length) throw Error('Invalid velocity material batch')
    for (let i = 0; i < pending.length; i++) {
      const row = pending[i]
      row.target = kernel.packet[offset + i * 5 + 4]
      if (row.target) row.sustained = false
    }
    pending.length = 0
  }
  run.queueTarget = (key: number, threshold: number, row: Target) => {
    if (!targets) {
      targets = fixedBatch('targets_v1', offset + 5 * pageSize, module)
      targets.packet[0] = materials.length
      targets.packet.set(materials, 2)
    }
    const p = targets.packet,
      at = offset + pending.length * 5
    p[at] = laws[Math.floor(key / n)]
    p[at + 1] = laws[key % n]
    p[at + 2] = row.approach
    p[at + 3] = threshold
    pending.push(row)
    if (pending.length === pageSize) flush()
  }
  function allocate(cap: number) {
    const batch = fixedBatch('contacts_v3', resolvedAt + cap + record * pageSize, module)
    const row = batch.packet
    row.set([fixed.length, n, links.length])
    row[10] = materials.length
    row.set(materials, materialAt)
    row.set(links, header + n * stride)
    bodies.forEach((b, i) => {
      const at = header + i * stride
      const { half, owner, contactMesh } = b.instance
      half.toArray(row, at + 7)
      row[at + 10] = contactMesh ? 3 : b.radius ? 1 : b.cylinder ? 2 : 0
      row[at + 11] = owners.get(owner)!
      row[at + 13] = b.invMass
      row[at + 18] = laws[i]
      row[at + 19] = b.radius
      row[at + 20] = siblings[i]
      row[at + 21] = b.instance.config.friction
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
    pending.length = 0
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
        // Projection may have moved the carrier between passes. Refresh child travel too.
        if (excluded || b.instance.assembly) {
          b.position.toArray(p, at)
          b.orientation.toArray(p, at + 3)
          b.travel.toArray(p, at + 14)
        }
        continue
      }
      b.position.toArray(p, at)
      b.orientation.toArray(p, at + 3)
      p[at + 12] = b.groups
      b.travel.toArray(p, at + 14)
      p[at + 17] = externalLoads ? 2 * h * b.acceleration.length() : gravityThreshold
      p[at + 22] = b.enabled ? b.bound : -1
    }
    let start = true
    for (;;) {
      const count = kernel.run()
      if (count < 0) throw Error('Invalid discrete collision pass')
      let row = kernel.packet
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
          points = row[at + 2]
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
        if (points < 0) {
          hit.n.toArray(row, at + 4)
          row[at + 7] = hit.overlap
          row[11] = k + 1
          if (kernel.run() !== 1) throw Error('Invalid mesh projection')
          row = kernel.packet
        }
        const properties = at + material
        visit(
          a,
          b,
          key,
          hit,
          first,
          row[properties + 1],
          row[at + 3],
          !!row[properties + 2],
          row[properties],
        )
        if (first) resolved.add(key)
      }
      if (row[5] < 0) break
    }
    flush()
  }
  run.execution = sweep ? (module ? ('rust-wasm' as const) : ('rust-node' as const)) : undefined
  return run
}
