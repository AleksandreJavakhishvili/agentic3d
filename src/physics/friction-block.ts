import { variableBatch } from './rigid-runtime.js'
import type { ElasticRow } from './normal-block.js'
import type { constraint } from './impulse.js'
import { packVelocities, readVelocities, type BodyIds } from './relax.js'

type Contact = ReturnType<typeof constraint>
type ContactRow = Contact['normal']
type Stats = { peakFactorEntries?: number; peakFrictionEntries: number; frictionBudgetHits: number }
export type CoupledMotor = {
  values: number[]
  terms: { row: ContactRow; weight: number }[]
  commit: (p: Float64Array, at: number) => void
}
let corrections: ReturnType<typeof variableBatch> | undefined

// Contact-only callers have already chosen the bordered solve, even
// if the coefficient of friction happens to be zero.
export function refineFriction(contacts: Contact[], stats?: Stats, joints: ElasticRow[] = []) {
  return correctRows(joints, contacts, stats, undefined, [], true)
}

// Displacements use the same solver on proxy bodies without recording
// live reactions. The interval only enters the nonlinear motor law.
export function correctRows(
  rows: (ElasticRow & { record?: () => void })[],
  contacts: Contact[],
  stats: Stats | undefined,
  h?: number,
  motors: CoupledMotor[] = [],
  forceFriction = false,
) {
  if (!rows.length && !contacts.length) return false
  const extra = motors.reduce((n, m) => n + m.values.length + 2 * m.terms.length, 0)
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
  let p = batch.resize(start + extra)
  p.set([rows.length, contacts.length, ids.size, h ?? 1, Number(forceFriction), 0, 0, 0, 0, 0])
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
  let at = start
  if (motors.length) {
    const slots = new Map(axes.map((axis, i) => [axis, i]))
    for (const motor of motors) {
      p.set(motor.values, at)
      at += motor.values.length
      for (const { row, weight } of motor.terms) {
        p[at++] = slots.get(row)!
        p[at++] = weight
      }
    }
  }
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
  if (h === undefined && !forceFriction) return true
  for (const [i, axis] of axes.entries()) axis.seedApplied(p[10 + 24 * i + 22])
  for (const row of rows) row.record?.()
  at = start
  for (const motor of motors) {
    motor.commit(p, at)
    at += motor.values.length + 2 * motor.terms.length
  }
  return true
}
