import { indexContacts, packVelocities, readVelocities, type BodyIds } from './relax.js'
import { variableBatch } from './rigid-runtime.js'
import { contactGroups } from './contact-groups.js'
import type { constraint } from './impulse.js'

type Contact = ReturnType<typeof constraint>
export type ElasticRow = Pick<Contact, 'normal' | 'target'> & {
  compliance: number
  bilateral: boolean
  maxImpulse?: number
}
type Row = (Contact & { compliance?: never; bilateral?: never; maxImpulse?: never }) | ElasticRow
type Body = Row['normal']['a']

export function normalGroups<T extends Row>(rows: T[], omit?: ReadonlySet<Body>) {
  return contactGroups(rows, ({ normal }) =>
    [normal.a, normal.b].filter((body) => body.invMass && !omit?.has(body)),
  )
}

export type SpringAxis = Pick<Contact, 'normal'> & {
  gain: number
  bias: number
  speed: number
  bilateral: boolean
}
type Batch = ReturnType<typeof variableBatch>
let shared: Batch | undefined

function block(rows: (Row | SpringAxis)[], mode: 0 | 1 | 2) {
  // A prepared block may be used after unrelated solves. Keep its geometry
  // in its own buffer and refresh only live state on each invocation.
  const batch = mode === 1 ? variableBatch('normal_v3') : (shared ??= variableBatch('normal_v3'))
  const ids: BodyIds = new Map()
  indexContacts(rows, ids)
  let loads = 6 + 24 * rows.length
  for (const r of rows) if ('friction' in r && r.friction > 0) loads += 38
  const velocities = loads + rows.length
  const p = batch.resize(velocities + 6 * ids.size)
  p.set([rows.length, ids.size, mode, 0, 0, 0])
  let at = 6
  for (const r of rows) {
    const a = ids.get(r.normal.a)!,
      b = ids.get(r.normal.b)!
    r.normal.packIndexedAxis(p, at, a, b)
    if ('gain' in r) {
      p.set([r.gain, r.bias, r.speed, Number(r.bilateral), r.normal.mass], at + 19)
    } else {
      const tangent = 'friction' in r && r.friction > 0
      p.set(
        [
          r.bilateral ? (r.maxImpulse ?? -2) : -1,
          Number(r.bilateral === true && r.compliance === 0 && r.maxImpulse === undefined),
          r.compliance ?? 0,
          Number(tangent),
          r.target,
        ],
        at + 19,
      )
      if (tangent) {
        r.u.packIndexedAxis(p, at + 24, a, b)
        r.v.packIndexedAxis(p, at + 43, a, b)
        at += 38
      }
    }
    at += 24
  }
  if (mode === 1) {
    p.fill(0, loads)
    if (batch.run() !== 1) return
    batch.packet[2] = 0
  }
  return () => {
    const packet = batch.packet
    for (let i = 0; i < rows.length; i++) packet[loads + i] = rows[i].normal.total()
    packVelocities(ids, packet, velocities)
    const result = batch.run()
    if (result < 0) throw Error('Invalid normal or spring packet')
    if (!result) return
    const out = batch.packet
    readVelocities(ids, out, velocities)
    for (let i = 0; i < rows.length; i++) rows[i].normal.seedApplied(out[loads + i])
    return out
  }
}

function normalBlock(rows: Row[], stats: { peakFactorEntries: number } | undefined, prepare: boolean) {
  if (rows.length < 2) return
  const run = block(rows, prepare ? 1 : 0)
  if (!run) return
  return () => {
    const result = run()
    if (!result) return false
    if (stats) stats.peakFactorEntries = Math.max(stats.peakFactorEntries, result[3])
    return true
  }
}

export function refineNormals(rows: Row[], stats?: { peakFactorEntries: number }) {
  return normalBlock(rows, stats, false)?.() ?? false
}
export function prepareNormalRefinement(rows: Row[], stats?: { peakFactorEntries: number }) {
  return normalBlock(rows, stats, true)
}

export function solveSpringAxes(
  rows: SpringAxis[],
  stats: { sparseGroups: number; matrixFreeGroups: number; unresolvedGroups: number },
) {
  if (!rows.length) return
  const out = block(rows, 2)!()!
  stats.sparseGroups += out[3]
  stats.matrixFreeGroups += out[4]
  stats.unresolvedGroups += out[5]
}
