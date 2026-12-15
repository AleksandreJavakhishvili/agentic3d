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

// Factor only the loaded principal submatrix, one sparse column at a
// time. Keep the factor for refinement without forming a matrix inverse.
function factor(rows: Row[], matrix: Map<number, number>[], active: boolean[], indices: number[]) {
  // Groups arrive in breadth-first order. Eliminate the outer layers
  // first to avoid connecting an entire frontier through its parents.
  const order = indices.slice().reverse()
  const pivotTolerance = 1e-12
  const columns = matrix.map(() => new Map<number, number>())
  const diagonal = new Float64Array(matrix.length)
  let entries = indices.length
  for (const i of order) {
    for (const [j, value] of matrix[i]) {
      if (j === i) diagonal[i] = value
      if (j < i && active[j]) {
        columns[i].set(j, value)
        entries++
      }
    }
  }
  let products = Math.max(65536, 256 * matrix.length)
  const maxEntries = Math.max(4096, 64 * matrix.length)
  if (entries > maxEntries) return
  for (const i of order) {
    const scale = matrix[i].get(i)!
    if (!(diagonal[i] > pivotTolerance * scale)) {
      // A closed chain can constrain the same motion more than once.
      // Set the redundant hard lock's impulse increment to zero only for
      // a numerically null Schur column. The full residual check below
      // still requires this equation to hold before any body is changed.
      const row = rows[i]
      if (
        !row.bilateral ||
        row.compliance !== 0 ||
        row.maxImpulse !== undefined ||
        !(scale > 0 && Number.isFinite(scale) && Math.abs(diagonal[i]) <= pivotTolerance * scale)
      )
        return
      for (const [j, x] of columns[i]) {
        const relative = Math.abs(x) / Math.sqrt(scale) / Math.sqrt(matrix[j].get(j)!)
        if (!(relative <= pivotTolerance)) return
      }
      diagonal[i] = 0
      continue
    }
    const pivot = Math.sqrt(diagonal[i])
    diagonal[i] = pivot
    const col = columns[i]
    products -= col.size * col.size
    if (products < 0) return
    for (const [j, value] of col) col.set(j, value / pivot)
    for (const [j, x] of col) {
      diagonal[j] -= x * x
      for (const [k, y] of col) {
        if (k >= j) continue
        const previous = columns[j].get(k)
        if (previous === undefined && ++entries > maxEntries) return
        columns[j].set(k, (previous ?? 0) - x * y)
      }
    }
  }
  function solve(rhs: Float64Array) {
    const solution = rhs.slice()
    for (const i of order) {
      if (diagonal[i] === 0) {
        solution[i] = 0
        continue
      }
      solution[i] /= diagonal[i]
      for (const [j, v] of columns[i]) solution[j] -= v * solution[i]
    }
    for (let k = indices.length - 1; k >= 0; k--) {
      const i = order[k]
      if (diagonal[i] === 0) continue
      for (const [j, v] of columns[i]) solution[i] -= v * solution[j]
      solution[i] /= diagonal[i]
    }
    return solution
  }
  return { solve, entries }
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

// The rows and their Jacobians stay fixed during one velocity solve.
// Only cache the factor for the full set. A releasing contact changes
// the active submatrix and must go through the unilateral checks again.
export function prepareNormalRefinement(rows: Row[], stats?: { peakFactorEntries: number }) {
  if (rows.length < 2) return
  const matrix = responses(rows)
  if (!matrix) return
  const cache: { full?: ReturnType<typeof factor> } = {}
  return () => correctNormals(rows, matrix, cache, stats)
}

// Contacts can only push. A bounded motor can push or pull up to its
// effort budget. An inactive row stays at the selected bound.
export function bound(row: Row, load: number) {
  if (!row.bilateral) return Math.max(0, load)
  const cap = row.maxImpulse
  return cap === undefined ? load : Math.min(cap, Math.max(-cap, load))
}

function correctNormals(
  rows: Row[],
  matrix: Map<number, number>[],
  cache: { full?: ReturnType<typeof factor> },
  stats?: { peakFactorEntries: number },
) {
  const n = rows.length
  const current = Float64Array.from(rows, (r) => r.normal.total())
  const residual = Float64Array.from(rows, impulseResidual)
  // Include touching rows even if the first scalar passes have not yet
  // propagated motion to them (for example, a long row of spheres).
  const active = rows.map((row, i) => row.bilateral || current[i] > 0 || residual[i] >= 0)
  const fixed = new Float64Array(n)
  for (let pass = 0; pass < 8; pass++) {
    const indices: number[] = []
    const rhs = residual.slice()
    const delta = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      if (active[i]) indices.push(i)
      else {
        delta[i] = fixed[i] - current[i]
        for (const [j, v] of matrix[i]) rhs[j] -= v * delta[i]
      }
    }
    const block =
      indices.length === n
        ? (cache.full ??= factor(rows, matrix, active, indices))
        : factor(rows, matrix, active, indices)
    if (!block) return false
    if (stats) stats.peakFactorEntries = Math.max(stats.peakFactorEntries, block.entries)
    const correction = block.solve(rhs)
    let drop = -1
    for (const i of indices) {
      delta[i] = correction[i]
      if (!Number.isFinite(delta[i] + current[i])) return false
      const load = delta[i] + current[i]
      fixed[i] = bound(rows[i], load)
      if (fixed[i] !== load) drop = i
    }
    if (drop >= 0) {
      active[drop] = false
      continue
    }
    let add = -1
    for (let i = 0; i < n; i++) {
      let gap = -residual[i]
      let magnitude = Math.abs(gap)
      for (const [j, v] of matrix[i]) {
        const term = v * delta[j]
        magnitude += Math.abs(term)
        gap += term
      }
      // Bound cancellation in the matrix product. The runtime audit
      // independently measures the final velocities in world units.
      const roundoff = (matrix[i].size + 2) * Number.EPSILON * magnitude
      if (!Number.isFinite(gap)) return false
      if (active[i]) {
        if (Math.abs(gap) > 1e-10 + roundoff) return false
      } else if ((fixed[i] > 0 ? -gap : gap) < -1e-10) add = i
    }
    if (add >= 0) {
      active[add] = true
      continue
    }
    for (let i = 0; i < n; i++) rows[i].normal.correct(delta[i])
    // Recompute the residual from the bodies, where opposing impulses
    // can cancel at a different precision than in the matrix product.
    for (let refinement = 0; refinement < 2; refinement++) {
      const errors = Float64Array.from(rows, impulseResidual)
      if (indices.every((i) => Math.abs(errors[i]) <= 1e-11)) break
      const update = block.solve(errors)
      if (
        indices.some((i) => {
          const load = rows[i].normal.total() + update[i]
          return !Number.isFinite(load) || bound(rows[i], load) !== load
        })
      )
        break
      for (const i of indices) rows[i].normal.correct(update[i])
    }
    return true
  }
  return false
}
