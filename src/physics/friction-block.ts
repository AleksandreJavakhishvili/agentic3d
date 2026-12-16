import { variableBatch } from './rigid-runtime.js'
import type { ElasticRow } from './normal-block.js'
import type { constraint } from './impulse.js'
import { packVelocities, readVelocities, type BodyIds } from './relax.js'

type Contact = ReturnType<typeof constraint>
type ContactRow = Contact['normal']
type Stats = { peakFactorEntries?: number; peakFrictionEntries: number; frictionBudgetHits: number }
let corrections: ReturnType<typeof variableBatch> | undefined

// Contact-only callers have already chosen the bordered solve, even
// if the coefficient of friction happens to be zero.
export function refineFriction(contacts: Contact[], stats?: Stats, rows: ElasticRow[] = []) {
  if (!rows.length && !contacts.length) return false
  const axes = [...rows.map((r) => r.normal), ...contacts.flatMap((c) => [c.normal, c.u, c.v])]
  const ids: BodyIds = new Map()
  const index = (body: ContactRow['a']) => {
    if (!ids.has(body)) ids.set(body, ids.size + 1)
  }
  for (const axis of axes) {
    index(axis.a)
    index(axis.b)
  }
  const velocities = 10 + 24 * axes.length
  const start = velocities + 6 * ids.size
  const batch = (corrections ??= variableBatch('coupled_v2'))
  let p = batch.resize(start)
  p.set([rows.length, contacts.length, ids.size, 1, 1, 0, 0, 0, 0, 0])
  for (const [i, axis] of axes.entries()) {
    const at = 10 + 24 * i
    axis.packIndexedAxis(p, at, ids.get(axis.a)!, ids.get(axis.b)!)
    if (i < rows.length) {
      const r = rows[i]
      p.set([r.target, r.bilateral ? (r.maxImpulse ?? -2) : -1, r.compliance], at + 19)
    } else if ((i - rows.length) % 3 === 0) {
      const c = contacts[(i - rows.length) / 3]
      p.set([c.target, c.friction, c.step], at + 19)
    } else p.fill(0, at + 19, at + 22)
    p[at + 22] = axis.total()
    p[at + 23] = 0
  }
  packVelocities(ids, p, velocities)
  const code = batch.run()
  if (code < 0) throw Error('Invalid coupled correction packet')
  p = batch.packet
  if (stats) {
    if (stats.peakFactorEntries !== undefined)
      stats.peakFactorEntries = Math.max(stats.peakFactorEntries, p[6])
    stats.peakFrictionEntries = Math.max(stats.peakFrictionEntries, p[7])
    stats.frictionBudgetHits += p[8]
  }
  if (!code) return false
  readVelocities(ids, p, velocities)
  for (const [i, axis] of axes.entries()) axis.seedApplied(p[10 + 24 * i + 22])
  return true
}
