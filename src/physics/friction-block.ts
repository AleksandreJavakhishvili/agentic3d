import { bound, impulseResidual, type ElasticRow } from './normal-block.js'
import type { constraint } from './impulse.js'

type Contact = ReturnType<typeof constraint>

// Rows are already in breadth-first order. A body can only transmit
// impulse between its first and last contact. Fixed supports are inert.
function bandwidth(rows: Contact[]) {
  const first = new Map<Contact['normal']['a'], number>()
  let span = 0
  for (const [index, { normal }] of rows.entries()) {
    for (const body of [normal.a, normal.b]) {
      if (!body.invMass) continue
      const start = first.get(body)
      if (start === undefined) first.set(body, index)
      else span = Math.max(span, index - start)
    }
  }
  return 3 * span + 2
}

// Store column j of row i at band + j - i. Row pivoting can double
// the upper bandwidth. Swap only the still-live portion of each row.
export function eliminateBand(matrix: Float64Array[], rhs: Float64Array, band: number) {
  const n = rhs.length
  for (let i = 0; i < n; i++) {
    const below = Math.min(band, n - 1 - i),
      right = Math.min(2 * band, n - 1 - i)
    const row = matrix[i]
    let pivot = 0
    for (let d = 1; d <= below; d++)
      if (Math.abs(matrix[i + d][band - d]) > Math.abs(matrix[i + pivot][band - pivot])) pivot = d
    if (!(Math.abs(matrix[i + pivot][band - pivot]) > 1e-13)) return false
    if (pivot) {
      const other = matrix[i + pivot]
      for (let k = band; k <= band + right; k++) {
        const value = row[k]
        row[k] = other[k - pivot]
        other[k - pivot] = value
      }
      ;[rhs[i], rhs[i + pivot]] = [rhs[i + pivot], rhs[i]]
    }
    for (let d = 1; d <= below; d++) {
      const other = matrix[i + d]
      const ratio = other[band - d] / row[band]
      if (ratio === 0) continue
      rhs[i + d] -= ratio * rhs[i]
      for (let k = band + 1; k <= band + right; k++) other[k - d] -= ratio * row[k]
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    const right = Math.min(2 * band, n - 1 - i)
    for (let d = 1; d <= right; d++) rhs[i] -= matrix[i][band + d] * rhs[i + d]
    rhs[i] /= matrix[i][band]
    if (!Number.isFinite(rhs[i])) return false
  }
  return true
}

// Semismooth Newton solve of the normal half-line and tangential disk
// projections. Work on trial totals until the entire group passes.
export function refineFriction(
  rows: Contact[],
  stats?: { peakFrictionEntries: number; frictionBudgetHits: number },
  joints: ElasticRow[] = [],
) {
  if (!rows.length) return false
  const offset = rows.length * 3
  const n = offset + joints.length
  // A joint can transmit a tangential update to a distant contact.
  // Charge a full band for mixed components under the same work budget.
  const band = joints.length ? n - 1 : bandwidth(rows)
  // Keep the original 72-axis dense work allowance. Narrow graphs
  // instead pay O(n * band²) and can span the full scene.
  if (n * (band + 1) ** 2 > Math.max(72 ** 3, n * 32 ** 2)) {
    if (stats) stats.frictionBudgetHits++
    return false
  }
  const axes = rows.flatMap((r) => [r.normal, r.u, r.v])
  for (const row of joints) axes.push(row.normal)
  const current = Float64Array.from(axes, (r) => r.total())
  const measured = (i: number) =>
    i >= offset
      ? -impulseResidual(joints[i - offset])
      : axes[i].speed() - (i % 3 === 0 ? rows[i / 3].target : 0)
  const initial = Float64Array.from(axes, (_, i) => measured(i))
  const start = axes.map((_, i) => (joints.length ? 0 : Math.max(0, i - (i % 3) + 2 - band)))
  const response = axes.map((r, i) => {
    const end = joints.length ? n : Math.min(n, i - (i % 3) + band + 1)
    const values = Float64Array.from(axes.slice(start[i], end), (other) => r.response(other))
    if (i >= offset) values[i] += joints[i - offset].compliance
    return values
  })
  const jac = axes.map(() => new Float64Array(3 * band + 1))
  if (stats)
    stats.peakFrictionEntries = Math.max(
      stats.peakFrictionEntries,
      n * (3 * band + 1) + response.reduce((sum, row) => sum + row.length, 0),
    )
  const error = new Float64Array(n)
  const velocity = new Float64Array(n)
  function evaluate(trial: Float64Array, derivative: boolean, correction?: Float64Array) {
    let roundoff = 0,
      norm = 0,
      valid = true
    for (let i = 0; i < n; i++) {
      let speed = initial[i]
      let magnitude = Math.abs(speed)
      for (let k = 0; k < response[i].length; k++) {
        const j = start[i] + k
        const term = response[i][k] * (correction ? -correction[j] : trial[j] - current[j])
        speed += term
        magnitude += Math.abs(term)
      }
      roundoff = Math.max(roundoff, (response[i].length + 2) * Number.EPSILON * magnitude)
      velocity[i] = speed
    }
    const tolerance = 1e-10 + Math.min(1e-8, roundoff)
    for (let i = 0; i < offset; i += 3) {
      const { normal, friction: mu, step } = rows[i / 3]
      // At a touching, unloaded contact choose the active derivative.
      // A strike can then propagate past the last scalar update in either
      // ordering. A separating point still takes the inactive branch.
      const load = trial[i],
        active = load >= normal.mass * velocity[i]
      const cap = mu * Math.max(0, load)
      const a = i + 1,
        b = i + 2
      const x = trial[a] - step * velocity[a],
        y = trial[b] - step * velocity[b]
      const length = Math.hypot(x, y)
      const stick = length <= cap && (cap > 0 || (active && load === 0 && mu > 0))
      const radial = cap > 0 && !stick ? cap / length : 0
      error[i] = active ? normal.mass * velocity[i] : load
      error[a] = stick ? step * velocity[a] : trial[a] - radial * x
      error[b] = stick ? step * velocity[b] : trial[b] - radial * y
      norm = Math.max(norm, Math.abs(error[i]) / normal.mass, Math.hypot(error[a], error[b]) / step)
      const slip = Math.hypot(velocity[a], velocity[b])
      const work = cap * slip + trial[a] * velocity[a] + trial[b] * velocity[b]
      valid &&=
        load >= 0 &&
        Math.hypot(trial[a], trial[b]) <= cap + 1e-11 &&
        (load <= 1e-11 || Math.abs(velocity[i]) <= tolerance) &&
        Math.abs(work) <= tolerance * Math.max(1, cap, cap * slip)
      if (!derivative) continue
      jac[i].fill(0)
      jac[a].fill(0)
      jac[b].fill(0)
      const u = length ? x / length : 0,
        v = length ? y / length : 0
      for (let k = 0; k < response[i].length; k++) {
        const j = start[i] + k
        const dn = Number(i === j),
          da = Number(a === j),
          db = Number(b === j)
        jac[i][band + j - i] = active ? normal.mass * response[i][k] : dn
        if (stick) {
          jac[a][band + j - a] = step * response[a][k]
          jac[b][band + j - b] = step * response[b][k]
        } else {
          // Derivative of cap * normalize(x,y) along column j.
          const cross = u * (db - step * response[b][k]) - v * (da - step * response[a][k])
          const dc = load > 0 ? mu * dn : 0
          jac[a][band + j - a] = da - u * dc + radial * v * cross
          jac[b][band + j - b] = db - v * dc - radial * u * cross
        }
      }
    }
    // Joint locks project onto the full line, stops onto a half-line
    // and drives onto their signed effort interval.
    for (let i = offset; i < n; i++) {
      const row = joints[i - offset]
      const step = 1 / response[i][i]
      const predicted = trial[i] - step * velocity[i]
      const projected = bound(row, predicted)
      const free = predicted === projected
      error[i] = free ? step * velocity[i] : trial[i] - projected
      norm = Math.max(norm, Math.abs(error[i]) / step)
      valid &&= Math.abs(trial[i] - bound(row, trial[i])) <= 1e-11
      if (!derivative) continue
      jac[i].fill(0)
      if (free) for (let j = 0; j < n; j++) jac[i][band + j - i] = step * response[i][j]
      else jac[i][band] = 1
      // Redundant locks can leave the Newton direction underdetermined.
      // Regularize only that direction. Acceptance still uses the original
      // velocity equations and the unmodified friction cone.
      if (row.bilateral && row.compliance === 0) jac[i][band] += 1e-9
    }
    return { norm, valid, tolerance }
  }
  let trial = current
  for (let pass = 0; pass < 12; pass++) {
    const { norm, valid, tolerance } = evaluate(trial, true)
    if (!Number.isFinite(norm)) return false
    if (valid && norm <= tolerance) {
      for (let i = 0; i < n; i++) axes[i].correct(trial[i] - current[i])
      // Opposing impulses can cancel on a light body. Solve again in
      // increments so sub-ulp corrections reach the body before rounding
      // into the larger accumulated impulses.
      for (let k = 0; k < 2; k++) {
        for (let i = 0; i < n; i++) {
          current[i] = axes[i].total()
          initial[i] = measured(i)
        }
        const check = evaluate(current, true)
        if (check.norm < 1e-13 || !eliminateBand(jac, error, band)) break
        const correction = error.slice()
        const next = current.map((value, i) => value - correction[i])
        const estimate = evaluate(next, false, correction)
        if (!estimate.valid || !(estimate.norm < check.norm)) break
        for (let i = 0; i < n; i++) axes[i].correct(-correction[i])
      }
      return true
    }
    if (!eliminateBand(jac, error, band)) return false
    const direction = error.slice()
    let accepted = false
    for (let alpha = 1; alpha >= 1 / 64; alpha /= 2) {
      const candidate = trial.map((x, i) => x - alpha * direction[i])
      if (evaluate(candidate, false).norm < norm) {
        trial = candidate
        accepted = true
        break
      }
    }
    if (!accepted) return false
  }
  return false
}
