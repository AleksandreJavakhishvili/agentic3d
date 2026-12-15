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

// A tangential update must leave every normal speed unchanged, including
// neighbors on either body. Include angular response even for parallel axes.
function coupled(row: Row, other: Row) {
  return (
    'friction' in row &&
    row.friction > 0 &&
    (other.normal.response(row.u) !== 0 || other.normal.response(row.v) !== 0)
  )
}

// Only rows with a shared dynamic endpoint can affect each other.
// Store the symmetric graph for residual checks. Bound work even when
// hundreds of contacts share one body and the graph becomes dense.
function responses(rows: Row[]) {
  const links = new Map<Body, number[]>()
  const matrix = rows.map(() => new Map<number, number>())
  let budget = Math.max(4096, 64 * rows.length) - rows.length
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i].normal
    if (coupled(rows[i], rows[i])) return
    matrix[i].set(i, row.response(row) + (rows[i].compliance ?? 0))
    for (const body of [row.a, row.b]) {
      if (!body.invMass) continue
      const neighbors = links.get(body)
      if (!neighbors) {
        links.set(body, [i])
        continue
      }
      for (const j of neighbors) {
        if (--budget < 0) return
        if (matrix[i].has(j)) continue
        if (coupled(rows[i], rows[j]) || coupled(rows[j], rows[i])) return
        const value = row.response(rows[j].normal)
        if (value !== 0) {
          matrix[i].set(j, value)
          matrix[j].set(i, value)
        }
      }
      neighbors.push(i)
    }
  }
  return matrix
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
  return prepareNormalRefinement(rows, stats)?.() ?? false
}

// A prepared block has constant Jacobians. Encode once for both Rust bindings.
// Layout: n, then (limit, hard lock, count, [column, value]...) per row,
// then n each of current loads, residuals, corrections and active flags.
export function prepareNormalRefinement(rows: Row[], stats?: { peakFactorEntries: number }) {
  const n = rows.length
  if (n < 2) return
  const matrix = responses(rows)
  if (!matrix) return
  const packet = new Float64Array(1 + 7 * n + 2 * matrix.reduce((sum, row) => sum + row.size, 0))
  packet[0] = n
  let at = 1
  for (const [i, row] of rows.entries()) {
    packet[at++] = row.bilateral ? (row.maxImpulse ?? Infinity) : -1
    packet[at++] = Number(row.bilateral && row.compliance === 0 && row.maxImpulse === undefined)
    packet[at++] = matrix[i].size
    for (const [j, v] of matrix[i]) {
      packet[at++] = j
      packet[at++] = v
    }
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
// Contacts can only push. A bounded motor can push or pull up to its
// effort budget. An inactive row stays at the selected bound.
export function bound(row: Row, load: number) {
  if (!row.bilateral) return Math.max(0, load)
  const cap = row.maxImpulse
  return cap === undefined ? load : Math.min(cap, Math.max(-cap, load))
}
