import { solveNormal } from './rigid-runtime.js'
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

// Compliance adds a diagonal impulse cost to the velocity equation.
// Contacts and cables cannot push past zero load. Bilateral links can.
export function impulseResidual(row: Row) {
  return row.target - row.normal.speed() - (row.compliance ?? 0) * row.normal.total()
}

// Correct existing impulses so loaded contacts reach the target speed
// and unloaded ones can separate. Keep the live rows untouched until
// the entire candidate satisfies unilateral contact.
export function refineNormals(rows: Row[], stats?: { peakFactorEntries: number }) {
  return normalBlock(rows, stats, false)?.() ?? false
}

// Joint iteration needs to know whether this group is eligible before
// scheduling a refinement. One-shot calls can build and solve together.
export function prepareNormalRefinement(rows: Row[], stats?: { peakFactorEntries: number }) {
  return normalBlock(rows, stats, true)
}
function normalBlock(rows: Row[], stats: { peakFactorEntries: number } | undefined, prepare: boolean) {
  const n = rows.length
  if (n < 2) return
  let size = 2 + 27 * n
  for (const row of rows) if ('friction' in row && row.friction > 0) size += 38
  const packet = new Float64Array(size)
  const ids = new Map<Body, number>()
  packet[0] = n
  let at = 2
  for (const row of rows) {
    row.normal.packAxis(packet, at, ids)
    packet[at + 19] = row.bilateral ? (row.maxImpulse ?? Infinity) : -1
    packet[at + 20] = Number(
      row.bilateral === true && row.compliance === 0 && row.maxImpulse === undefined,
    )
    packet[at + 21] = row.compliance ?? 0
    at += 23
    if ('friction' in row && row.friction > 0) {
      packet[at - 1] = 1
      row.u.packAxis(packet, at, ids)
      row.v.packAxis(packet, at + 19, ids)
      at += 38
    }
  }
  if (prepare) {
    packet[1] = 1
    if (solveNormal(packet, false) < 0) return
    packet[1] = 0
  }
  return () => {
    // Re-read velocities after applying each correction. Opposing impulses
    // may cancel at different precision on bodies and in the matrix.
    for (let pass = 0; pass < 3; pass++) {
      let settled = true
      for (let i = 0; i < n; i++) {
        packet[at + i] = rows[i].normal.total()
        const error = (packet[at + n + i] = impulseResidual(rows[i]))
        if (packet[at + 3 * n + i] && Math.abs(error) > 1e-11) settled = false
      }
      if (pass && settled) break
      const peak = solveNormal(packet, pass > 0)
      if (peak < 0) return pass > 0
      if (stats) stats.peakFactorEntries = Math.max(stats.peakFactorEntries, peak)
      for (let i = 0; i < n; i++) {
        if (!pass || packet[at + 3 * n + i]) rows[i].normal.correct(packet[at + 2 * n + i])
      }
    }
    return true
  }
}
