import { impulseResidual, type ElasticRow } from './normal-block.js'

type Body = ElasticRow['normal']['a']

// If sparse factorization exceeds its fill or work limit, compute the
// response to a trial impulse vector with two linear sweeps. Only the
// scratch velocities and spins change during the search.
export function refineElastic(rows: ElasticRow[]) {
  const scratch = new Map<Body, Body>()
  function copy(body: Body) {
    let state = scratch.get(body)
    if (!state) {
      state = { ...body, velocity: body.velocity.clone(), spin: body.spin.clone() }
      scratch.set(body, state)
    }
    return state
  }
  const pairs = rows.map(({ normal }) => [copy(normal.a), copy(normal.b)])
  const n = rows.length
  const product = new Float64Array(n)
  function multiply(x: Float64Array) {
    for (const body of scratch.values()) {
      body.velocity.setScalar(0)
      body.spin.setScalar(0)
    }
    for (let i = 0; i < n; i++) rows[i].normal.accumulate(x[i], pairs[i][0], pairs[i][1])
    for (let i = 0; i < n; i++)
      product[i] = rows[i].normal.speed(pairs[i][0], pairs[i][1]) + rows[i].compliance * x[i]
  }
  const current = Float64Array.from(rows, (r) => r.normal.total())
  const rhs = Float64Array.from(rows, impulseResidual)
  const active = rows.map((r, i) => r.bilateral || current[i] > 0 || rhs[i] > 0)
  const delta = new Float64Array(n),
    direction = new Float64Array(n),
    residual = new Float64Array(n)
  // Precondition by the positive compliance diagonal. Even a redundant
  // set of mounts on one rigid body adds at most six independent modes.
  let budget = 128
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < n; i++) delta[i] = active[i] ? 0 : -current[i]
    multiply(delta)
    for (let i = 0; i < n; i++) residual[i] = active[i] ? rhs[i] - product[i] : 0
    let previous = 0
    direction.fill(0)
    while (budget-- > 0) {
      let norm = 0,
        peak = 0
      for (let i = 0; i < n; i++) {
        norm += (residual[i] * residual[i]) / rows[i].compliance
        peak = Math.max(peak, Math.abs(residual[i]))
      }
      if (peak <= 1e-11) break
      const beta = previous ? norm / previous : 0
      for (let i = 0; i < n; i++) direction[i] = residual[i] / rows[i].compliance + beta * direction[i]
      multiply(direction)
      let curvature = 0
      for (let i = 0; i < n; i++) curvature += direction[i] * product[i]
      if (!(curvature > 0) || !Number.isFinite(norm)) return false
      const step = norm / curvature
      for (let i = 0; i < n; i++)
        if (active[i]) {
          delta[i] += step * direction[i]
          residual[i] -= step * product[i]
        }
      previous = norm
    }
    // Check the actual product, not the recursively updated residual.
    multiply(delta)
    let changed = false
    for (let i = 0; i < n; i++) {
      const gap = product[i] - rhs[i]
      const load = current[i] + delta[i]
      if (!Number.isFinite(gap) || !Number.isFinite(load)) return false
      if (active[i] && Math.abs(gap) > 1e-8 + 1e-12 * Math.abs(rhs[i])) return false
      if (!rows[i].bilateral && (active[i] ? load < 0 : gap < -1e-10)) {
        active[i] = !active[i]
        changed = true
      }
    }
    if (changed) continue
    for (let i = 0; i < n; i++) rows[i].normal.correct(delta[i])
    return true
  }
  return false
}
