import type { constraint } from './impulse.js'

type Contact = ReturnType<typeof constraint>

// Sliding couples the friction radius to the normal load. Its Jacobian
// is nonsymmetric, so use row pivoting instead of the normal Cholesky.
function eliminate(matrix: Float64Array[], rhs: Float64Array) {
  const n = rhs.length
  for (let i = 0; i < n; i++) {
    let pivot = i
    for (let j = i + 1; j < n; j++) if (Math.abs(matrix[j][i]) > Math.abs(matrix[pivot][i])) pivot = j
    if (!(Math.abs(matrix[pivot][i]) > 1e-13)) return false
    if (pivot !== i) {
      ;[matrix[i], matrix[pivot]] = [matrix[pivot], matrix[i]]
      ;[rhs[i], rhs[pivot]] = [rhs[pivot], rhs[i]]
    }
    for (let j = i + 1; j < n; j++) {
      const ratio = matrix[j][i] / matrix[i][i]
      if (!ratio) continue
      rhs[j] -= ratio * rhs[i]
      for (let k = i + 1; k < n; k++) matrix[j][k] -= ratio * matrix[i][k]
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) rhs[i] -= matrix[i][j] * rhs[j]
    rhs[i] /= matrix[i][i]
    if (!Number.isFinite(rhs[i])) return false
  }
  return true
}

// Semismooth Newton solve of the normal half-line and tangential disk
// projections. Work on trial totals until the entire group passes.
export function refineFriction(rows: Contact[]) {
  if (!rows.length || rows.length > 24) return false
  const axes = rows.flatMap((r) => [r.normal, r.u, r.v])
  const n = axes.length
  const current = Float64Array.from(axes, (r) => r.total())
  const measured = (i: number) => axes[i].speed() - (i % 3 === 0 ? rows[i / 3].target : 0)
  const initial = Float64Array.from(axes, (_, i) => measured(i))
  const response = axes.map((r) => Float64Array.from(axes, (other) => r.response(other)))
  const jac = axes.map(() => new Float64Array(n))
  const error = new Float64Array(n)
  const velocity = new Float64Array(n)
  function evaluate(trial: Float64Array, derivative: boolean, correction?: Float64Array) {
    let roundoff = 0,
      norm = 0,
      valid = true
    for (let i = 0; i < n; i++) {
      let speed = initial[i]
      let magnitude = Math.abs(speed)
      for (let j = 0; j < n; j++) {
        const term = response[i][j] * (correction ? -correction[j] : trial[j] - current[j])
        speed += term
        magnitude += Math.abs(term)
      }
      roundoff = Math.max(roundoff, (n + 2) * Number.EPSILON * magnitude)
      velocity[i] = speed
    }
    const tolerance = 1e-10 + Math.min(1e-8, roundoff)
    for (let i = 0; i < n; i += 3) {
      const { normal, friction: mu, step } = rows[i / 3]
      const load = trial[i],
        active = load > normal.mass * velocity[i]
      const cap = mu * Math.max(0, load)
      const a = i + 1,
        b = i + 2
      const x = trial[a] - step * velocity[a],
        y = trial[b] - step * velocity[b]
      const length = Math.hypot(x, y)
      const stick = cap > 0 && length <= cap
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
      const u = length ? x / length : 0,
        v = length ? y / length : 0
      for (let j = 0; j < n; j++) {
        const dn = Number(i === j),
          da = Number(a === j),
          db = Number(b === j)
        jac[i][j] = active ? normal.mass * response[i][j] : dn
        if (stick) {
          jac[a][j] = step * response[a][j]
          jac[b][j] = step * response[b][j]
        } else {
          // Derivative of cap * normalize(x,y) along column j.
          const cross = u * (db - step * response[b][j]) - v * (da - step * response[a][j])
          const dc = load > 0 ? mu * dn : 0
          jac[a][j] = da - u * dc + radial * v * cross
          jac[b][j] = db - v * dc - radial * u * cross
        }
      }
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
        if (check.norm < 1e-13 || !eliminate(jac, error)) break
        const correction = error.slice()
        const next = current.map((value, i) => value - correction[i])
        const estimate = evaluate(next, false, correction)
        if (!estimate.valid || !(estimate.norm < check.norm)) break
        for (let i = 0; i < n; i++) axes[i].correct(-correction[i])
      }
      return true
    }
    if (!eliminate(jac, error)) return false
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
