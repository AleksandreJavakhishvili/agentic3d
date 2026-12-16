import type { constraint } from './impulse.js'
import { variableBatch } from './rigid-runtime.js'
type Contact = ReturnType<typeof constraint>
type Body = Contact['normal']['a']

export type BodyIds = Map<Body, number>
export function indexContacts(rows: Pick<Contact, 'normal'>[], ids: BodyIds) {
  for (const {
    normal: { a, b },
  } of rows) {
    if (!ids.has(a)) ids.set(a, ids.size + 1)
    if (!ids.has(b)) ids.set(b, ids.size + 1)
  }
}
export function packContactAxes(rows: Contact[], ids: BodyIds, packet: Float64Array, offset: number) {
  for (let i = 0; i < rows.length; i++) {
    const { normal, u, v, target, friction, step } = rows[i]
    const at = offset + 66 * i
    const a = ids.get(normal.a)!,
      b = ids.get(normal.b)!
    normal.packIndexedAxis(packet, at, a, b)
    u.packIndexedAxis(packet, at + 22, a, b)
    v.packIndexedAxis(packet, at + 44, a, b)
    packet[at + 19] = normal.mass
    packet[at + 20] = friction
    packet[at + 21] = target
    packet[at + 41] = step
  }
}

export function packContactState(rows: Contact[], ids: BodyIds, packet: Float64Array, loads: number) {
  const velocities = loads + 4 * rows.length
  for (let i = 0; i < rows.length; i++) {
    const { normal, u, v } = rows[i]
    packet[loads + 4 * i] = normal.total()
    packet[loads + 4 * i + 1] = u.total()
    packet[loads + 4 * i + 2] = v.total()
    packet[loads + 4 * i + 3] = 0
  }
  packVelocities(ids, packet, velocities)
}
export function packVelocities(ids: BodyIds, packet: Float64Array, velocities: number) {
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
  readVelocities(ids, packet, velocities)
}
export function readVelocities(ids: BodyIds, packet: Float64Array, velocities: number) {
  for (const [body, id] of ids) {
    const at = velocities + 6 * (id - 1)
    body.velocity.fromArray(packet, at)
    body.spin.fromArray(packet, at + 3)
  }
}
type SolverStats = {
  velocityPasses: number
  velocityLimitHits: number
  normalBlocks: number
  frictionBlocks: number
  peakFactorEntries: number
  peakFrictionEntries: number
  frictionBudgetHits: number
}

// Keep fixed endpoint velocities too, since moving platforms and drives
// contribute relative speed even when they do not connect two islands.
function contactPacket(name: 'relax_v1' | 'relax_v2', module?: WebAssembly.Module) {
  let batch: ReturnType<typeof variableBatch> | undefined
  const ids: BodyIds = new Map()
  return (rows: Contact[], first: number, second: number, third: number) => {
    batch ??= variableBatch(name, module)
    ids.clear()
    indexContacts(rows, ids)
    const n = rows.length,
      loads = 5 + 66 * n,
      end = loads + 4 * n + 6 * ids.size
    const packet = batch.resize(end + (name === 'relax_v2' ? 7 : 0))
    packet.set([n, ids.size, first, second, third])
    packContactAxes(rows, ids, packet, 5)
    packContactState(rows, ids, packet, loads)
    const code = batch.run()
    if (code < 0) throw Error('Invalid rigid contact relaxation packet')
    const pending = name === 'relax_v1' && !code ? new Set<Contact>() : undefined
    readContacts(rows, ids, batch.packet, loads, pending)
    ids.clear()
    return { code, pending, output: batch.packet, end }
  }
}

export function independentContacts(angular: boolean, stats: SolverStats, module?: WebAssembly.Module) {
  const run = contactPacket('relax_v2', module)
  return (rows: Contact[], supported: number, pair = false) => {
    if (!rows.length) return
    const { output: p, end: i } = run(rows, supported, Number(pair), Number(angular))
    stats.velocityPasses += p[i]
    stats.velocityLimitHits += p[i + 1]
    stats.normalBlocks += p[i + 2]
    stats.frictionBlocks += p[i + 3]
    stats.peakFactorEntries = Math.max(stats.peakFactorEntries, p[i + 4])
    stats.peakFrictionEntries = Math.max(stats.peakFrictionEntries, p[i + 5])
    stats.frictionBudgetHits += p[i + 6]
  }
}

// Scalar sweeps remain independently testable against reference solutions.
export function contactRelaxation(module?: WebAssembly.Module) {
  const run = contactPacket('relax_v1', module)
  return (rows: Contact[], limit: number, stats: { velocityPasses: number }, preload = 0, omega = 1) => {
    if (!rows.length) return
    if (!limit) return new Set(rows)
    const { code, pending } = run(rows, preload, limit, omega)
    stats.velocityPasses += code || limit
    return pending
  }
}
