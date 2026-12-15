import type { constraint } from './impulse.js'
import { relaxationKernel } from './rigid-runtime.js'
type Contact = ReturnType<typeof constraint>
type Body = Contact['normal']['a']

export type BodyIds = Map<Body, number>
export function indexContacts(rows: Contact[], ids: BodyIds) {
  for (const {
    normal: { a, b },
  } of rows) {
    if (!ids.has(a)) ids.set(a, ids.size + 1)
    if (!ids.has(b)) ids.set(b, ids.size + 1)
  }
}
export function packContacts(
  rows: Contact[],
  ids: BodyIds,
  packet: Float64Array,
  offset: number,
  loads: number,
) {
  const n = rows.length,
    velocities = loads + 4 * n
  for (let i = 0; i < n; i++) {
    const { normal, u, v, target, friction, step } = rows[i]
    const at = offset + 66 * i
    normal.packAxis(packet, at, ids)
    u.packAxis(packet, at + 22, ids)
    v.packAxis(packet, at + 44, ids)
    packet[at + 19] = normal.mass
    packet[at + 20] = friction
    packet[at + 21] = target
    packet[at + 41] = step
    packet[loads + 4 * i] = normal.total()
    packet[loads + 4 * i + 1] = u.total()
    packet[loads + 4 * i + 2] = v.total()
    packet[loads + 4 * i + 3] = 0
  }
  for (const [body, id] of ids) {
    const at = velocities + 6 * (id - 1)
    body.velocity.toArray(packet, at)
    body.spin.toArray(packet, at + 3)
  }
}
export function readContacts(
  rows: Contact[],
  ids: BodyIds,
  packet: Float64Array,
  loads: number,
  pending?: Set<Contact>,
) {
  const n = rows.length,
    velocities = loads + 4 * n
  for (let i = 0; i < n; i++) {
    const { normal, u, v } = rows[i]
    const at = loads + 4 * i
    normal.seedApplied(packet[at])
    u.seedApplied(packet[at + 1])
    v.seedApplied(packet[at + 2])
    if (pending && packet[at + 3] >= 1e-11) pending.add(rows[i])
  }
  for (const [body, id] of ids) {
    const at = velocities + 6 * (id - 1)
    body.velocity.fromArray(packet, at)
    body.spin.fromArray(packet, at + 3)
  }
}
// One dispatch per group, independent of iteration count. Keep fixed endpoint
// velocities too, since moving platforms and drives contribute relative speed.
export function contactRelaxation(module?: WebAssembly.Module) {
  let run: ReturnType<typeof relaxationKernel> | undefined
  let scratch = new Float64Array(0)
  const ids = new Map<Body, number>()
  return (rows: Contact[], limit: number, stats: { velocityPasses: number }, preload = 0, omega = 1) => {
    const n = rows.length
    if (!n) return
    if (!limit) return new Set(rows)
    run ??= relaxationKernel(module)
    ids.clear()
    indexContacts(rows, ids)
    const loads = 5 + 66 * n,
      velocities = loads + 4 * n,
      size = velocities + 6 * ids.size
    if (scratch.length < size) scratch = new Float64Array(Math.max(size, 2 * scratch.length))
    const packet = scratch.subarray(0, size)
    packet.set([n, ids.size, preload, limit, omega])
    packContacts(rows, ids, packet, 5, loads)
    const passes = run(packet)
    if (passes < 0) throw Error('Invalid rigid contact relaxation packet')
    stats.velocityPasses += passes || limit
    const pending = passes ? undefined : new Set<Contact>()
    readContacts(rows, ids, packet, loads, pending)
    ids.clear()
    return pending
  }
}
