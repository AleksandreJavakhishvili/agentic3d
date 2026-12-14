import type { constraint } from './impulse.js'

type Row = ReturnType<typeof constraint>
type Body = Row['normal']['a']

// Group only rows which share a moving body. Two piles on the same floor
// are independent, and a sliding pile should not disable other groups.
export function normalGroups(rows: Row[]) {
  if (!rows.some((row) => !row.friction)) return []
  const links = new Map<Body, Row[]>()
  for (const row of rows) {
    for (const body of [row.normal.a, row.normal.b]) {
      if (!body.invMass) continue
      const list = links.get(body)
      if (list) list.push(row)
      else links.set(body, [row])
    }
  }
  const groups: Row[][] = []
  const seen = new Set<Row>()
  for (const start of rows) {
    if (seen.has(start)) continue
    const group = [start]
    seen.add(start)
    for (const { normal } of group) {
      for (const body of [normal.a, normal.b]) {
        const neighbors = links.get(body)
        if (!neighbors) continue
        links.delete(body)
        for (const next of neighbors) {
          if (seen.has(next)) continue
          seen.add(next)
          group.push(next)
        }
      }
    }
    if (group.every((row) => !row.friction)) groups.push(group)
  }
  return groups
}

// Solve the active principal submatrix by Cholesky factorization.
// Reject dependent constraints without regularizing the physical system.
function solveActive(matrix: Float64Array[], rhs: Float64Array, indices: number[]) {
  const n = indices.length
  const lower = new Float64Array(n * n)
  const solution = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const row = matrix[indices[i]]
    let value = rhs[indices[i]]
    for (let j = 0; j <= i; j++) {
      let term = row[indices[j]]
      for (let k = 0; k < j; k++) term -= lower[i * n + k] * lower[j * n + k]
      if (j === i) {
        if (!(term > 1e-12 * row[indices[i]])) return
        lower[i * n + i] = Math.sqrt(term)
      } else {
        lower[i * n + j] = term / lower[j * n + j]
        value -= lower[i * n + j] * solution[j]
      }
    }
    solution[i] = value / lower[i * n + i]
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) solution[i] -= lower[j * n + i] * solution[j]
    solution[i] /= lower[i * n + i]
  }
  return solution
}

// Correct existing impulses so loaded contacts reach the target speed
// and unloaded ones can separate. Keep the live rows untouched until
// the entire candidate satisfies unilateral contact.
export function refineNormals(rows: Row[]) {
  const n = rows.length
  if (n < 2 || n > 64 || rows.some((row) => row.friction)) return false
  const matrix = rows.map((a) => Float64Array.from(rows, (b) => a.normal.response(b.normal)))
  const current = Float64Array.from(rows, (r) => r.normal.total())
  const residual = Float64Array.from(rows, (r) => r.target - r.normal.speed())
  const active = rows.map((_, i) => current[i] > 0 || residual[i] > 0)
  for (let pass = 0; pass < 8; pass++) {
    const indices: number[] = []
    const rhs = residual.slice()
    const delta = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      if (active[i]) indices.push(i)
      else {
        delta[i] = -current[i]
        for (let j = 0; j < n; j++) rhs[j] += matrix[j][i] * current[i]
      }
    }
    const correction = solveActive(matrix, rhs, indices)
    if (!correction) return false
    let drop = -1
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k]
      delta[i] = correction[k]
      if (!Number.isFinite(delta[i] + current[i])) return false
      if (delta[i] + current[i] < 0) drop = i
    }
    if (drop >= 0) {
      active[drop] = false
      continue
    }
    let add = -1
    for (let i = 0; i < n; i++) {
      let gap = -residual[i]
      let magnitude = Math.abs(gap)
      for (let j = 0; j < n; j++) {
        const term = matrix[i][j] * delta[j]
        magnitude += Math.abs(term)
        gap += term
      }
      // Bound cancellation in the matrix product. The runtime audit
      // independently measures the final velocities in world units.
      const roundoff = (n + 2) * Number.EPSILON * magnitude
      if (!Number.isFinite(gap)) return false
      if (active[i]) {
        if (Math.abs(gap) > 1e-10 + roundoff) return false
      } else if (gap < -1e-10) add = i
    }
    if (add >= 0) {
      active[add] = true
      continue
    }
    for (let i = 0; i < n; i++) rows[i].normal.correct(delta[i])
    // Recompute the residual from the bodies, where opposing impulses
    // can cancel at a different precision than in the matrix product.
    for (let refinement = 0; refinement < 2; refinement++) {
      const errors = Float64Array.from(rows, (r) => r.target - r.normal.speed())
      if (indices.every((i) => Math.abs(errors[i]) <= 1e-11)) break
      const update = solveActive(matrix, errors, indices)
      if (
        !update ||
        indices.some((i, k) => {
          const load = rows[i].normal.total() + update[k]
          return !Number.isFinite(load) || load < 0
        })
      )
        break
      for (let k = 0; k < indices.length; k++) rows[indices[k]].normal.correct(update[k])
    }
    return true
  }
  return false
}
