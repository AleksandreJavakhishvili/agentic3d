import { bandStride, eliminateBand } from './band.js'
import { bound, impulseResidual, normalGroups, type ElasticRow } from './normal-block.js'
import type { constraint } from './impulse.js'

type Contact = ReturnType<typeof constraint>
type Body = Contact['normal']['a']

function busiestBody(axes: Contact['normal'][], shared: ReadonlySet<Body>) {
  const counts = new Map<Body, number>()
  let hub: Body | undefined,
    max = 0
  for (const axis of axes)
    for (const body of [axis.a, axis.b]) {
      if (!body.invMass || shared.has(body)) continue
      const count = (counts.get(body) ?? 0) + 1
      counts.set(body, count)
      if (count > max) {
        hub = body
        max = count
      }
    }
  return hub
}

// A body constrained from two shared neighbors can leave a singular
// local block when both neighbors are removed from the band.
function bridgeBody(axes: Contact['normal'][], shared: ReadonlySet<Body>) {
  if (shared.size < 2) return
  const first = new Map<Body, Body>()
  for (const { a, b } of axes) {
    if (shared.has(a) === shared.has(b)) continue
    const [hub, local] = shared.has(a) ? [a, b] : [b, a]
    if (!local.invMass) continue
    const prior = first.get(local)
    if (prior && prior !== hub) return local
    first.set(local, hub)
  }
}

// Interleave joints with contacts in breadth-first order. Only axes
// sharing a moving endpoint can have a nonzero response. Keep a common
// column range for all three axes of a contact for the disk derivative.
function layout(rows: Contact[], joints: ElasticRow[], shared: ReadonlySet<Body>) {
  const ordered = joints.length || shared.size ? normalGroups([...rows, ...joints], shared).flat() : rows
  const first = new Map<Body, number>()
  const axes: Contact['normal'][] = []
  const contacts: { row: Contact; i: number }[] = []
  const locks: { row: ElasticRow; i: number }[] = []
  const lower: number[] = [],
    upper: number[] = []
  let band = 2
  for (const row of ordered) {
    const i = axes.length
    axes.push(row.normal)
    if ('friction' in row) {
      contacts.push({ row, i })
      axes.push(row.u, row.v)
    } else locks.push({ row, i })
    const last = axes.length - 1
    for (let j = i; j <= last; j++) {
      lower.push(i)
      upper.push(last)
    }
    for (const body of [row.normal.a, row.normal.b]) {
      if (!body.invMass || shared.has(body)) continue
      const start = first.get(body)
      if (start === undefined) first.set(body, i)
      else band = Math.max(band, last - start)
    }
  }
  return { axes, contacts, locks, lower, upper, band }
}

// Semismooth Newton solve of the normal half-line and tangential disk
// projections. Work on trial totals until the entire group passes.
export function refineFriction(
  rows: Contact[],
  stats?: { peakFrictionEntries: number; frictionBudgetHits: number },
  joints: ElasticRow[] = [],
) {
  if (!rows.length && !joints.length) return false
  const shared = new Set<Body>()
  let plan = layout(rows, joints, shared)
  const n = plan.axes.length
  const budget = Math.max(72 ** 3, n * 32 ** 2)
  // The reduction skips zero entries in the impulse response. Each
  // axis has at most two endpoints, hence at most 12 active columns.
  const work = (band: number, width: number, direct: number) =>
    n * ((band + 1) ** 2 + width * (2 * (band + 1) + Math.min(width, 12))) + (width + direct) ** 3
  let width = 0
  const direct: number[] = []
  // Each shared body contributes six velocity components. Charge the
  // local band, border columns and dense reduced solve before allocating.
  while (true) {
    const over = work(plan.band, width, direct.length) > budget
    const hub = over ? busiestBody(plan.axes, shared) : bridgeBody(plan.axes, shared)
    if (!over && !hub) break
    if (!hub || work(0, width + 6, direct.length) > budget) {
      if (stats) stats.frictionBudgetHits++
      return false
    }
    shared.add(hub)
    width += 6
    plan = layout(rows, joints, shared)
    direct.length = 0
    for (const [i, { a, b }] of plan.axes.entries())
      if ((!a.invMass || shared.has(a)) && (!b.invMass || shared.has(b))) direct.push(i)
  }
  const { axes, contacts, locks, lower, upper, band } = plan
  const size = width + direct.length
  const current = Float64Array.from(axes, (r) => r.total())
  const baseSpeed = new Float64Array(n)
  function measure() {
    for (const { row, i } of contacts) {
      baseSpeed[i] = row.normal.speed() - row.target
      baseSpeed[i + 1] = row.u.speed()
      baseSpeed[i + 2] = row.v.speed()
    }
    for (const { row, i } of locks) baseSpeed[i] = -impulseResidual(row)
  }
  measure()
  const start = upper.map((last) => Math.max(0, last - band))
  const changes = width ? axes.map(() => new Array<number>(width).fill(0)) : undefined
  const response = axes.map((r, i) => {
    const end = Math.min(n, lower[i] + band + 1)
    const values = new Float64Array(end - start[i] + width)
    for (let j = start[i]; j < end; j++)
      values[j - start[i]] = r.response(axes[j], width ? shared : undefined)
    if (changes) {
      let offset = 0
      for (const body of shared) {
        if (body === r.a || body === r.b) {
          const f = r.bodyFactors(body)
          for (let k = 0; k < 6; k++) changes[i][offset + k] = f.change[k]
          values.set(f.project, end - start[i] + offset)
        }
        offset += 6
      }
    }
    return values
  })
  for (const { row, i } of locks) response[i][i - start[i]] += row.compliance
  const tail = bandStride(band)
  const jac = axes.map(() => new Float64Array(tail + width))
  if (stats)
    stats.peakFrictionEntries = Math.max(
      stats.peakFrictionEntries,
      n * (tail + 2 * width) +
        (size ? size * bandStride(size - 1) : 0) +
        response.reduce((sum, row) => sum + row.length, 0),
    )
  const error = new Float64Array(n)
  const velocity = new Float64Array(n)
  // Local columns shift with the row. Shared velocity columns have
  // the same offset across the entire matrix, including contact triples.
  const delta = new Float64Array(width)
  function evaluate(trial: Float64Array, derivative: boolean, correction?: Float64Array) {
    delta.fill(0)
    if (correction && changes)
      for (let j = 0; j < n; j++)
        for (let k = 0; k < width; k++) delta[k] += changes[j][k] * correction[j]
    let roundoff = 0,
      norm = 0,
      valid = true
    for (let i = 0; i < n; i++) {
      let speed = baseSpeed[i]
      let magnitude = Math.abs(speed)
      if (correction)
        for (let k = 0; k < response[i].length; k++) {
          const edge = k - response[i].length + width
          const term = -response[i][k] * (edge < 0 ? correction[start[i] + k] : delta[edge])
          speed += term
          magnitude += Math.abs(term)
        }
      roundoff = Math.max(roundoff, (response[i].length + 2) * Number.EPSILON * magnitude)
      velocity[i] = speed
    }
    const tolerance = 1e-10 + Math.min(1e-8, roundoff)
    for (const { row, i } of contacts) {
      const { normal, friction: mu, step } = row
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
        const edge = k - response[i].length + width
        const j = edge < 0 ? start[i] + k : n
        const normalCol = edge < 0 ? band + j - i : tail + edge
        const uCol = edge < 0 ? normalCol - 1 : normalCol
        const vCol = edge < 0 ? normalCol - 2 : normalCol
        const dn = Number(i === j),
          da = Number(a === j),
          db = Number(b === j)
        jac[i][normalCol] = active ? normal.mass * response[i][k] : dn
        if (stick) {
          jac[a][uCol] = step * response[a][k]
          jac[b][vCol] = step * response[b][k]
        } else {
          // Derivative of cap * normalize(x,y) along column j.
          const cross = u * (db - step * response[b][k]) - v * (da - step * response[a][k])
          const dc = load > 0 ? mu * dn : 0
          jac[a][uCol] = da - u * dc + radial * v * cross
          jac[b][vCol] = db - v * dc - radial * u * cross
        }
      }
    }
    // Joint locks project onto the full line, stops onto a half-line
    // and drives onto their signed effort interval.
    for (const { row, i } of locks) {
      const step =
        1 / (width ? row.normal.response(row.normal) + row.compliance : response[i][i - start[i]])
      const predicted = trial[i] - step * velocity[i]
      const projected = bound(row, predicted)
      const free = predicted === projected
      error[i] = free ? step * velocity[i] : trial[i] - projected
      norm = Math.max(norm, Math.abs(error[i]) / step)
      valid &&= Math.abs(trial[i] - bound(row, trial[i])) <= 1e-11
      if (!derivative) continue
      jac[i].fill(0)
      if (free)
        for (let j = 0; j < response[i].length; j++) {
          const edge = j - response[i].length + width
          jac[i][edge < 0 ? band + start[i] + j - i : tail + edge] = step * response[i][j]
        }
      else jac[i][band] = 1
    }
    return { norm, valid, tolerance }
  }
  function solveDirection(trial: Float64Array) {
    if (eliminateBand(jac, error, band, changes, direct)) return true
    if (!locks.some(({ row }) => row.bilateral && row.compliance === 0)) return false
    // Only regularize after a singular pivot. Redundant hard locks may
    // admit several impulses for the same motion.
    evaluate(trial, true)
    for (const { row, i } of locks) if (row.bilateral && row.compliance === 0) jac[i][band] += 1e-9
    return eliminateBand(jac, error, band, changes, direct)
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
        }
        measure()
        const check = evaluate(current, true)
        if (check.norm < 1e-13 || !solveDirection(current)) break
        const correction = error.slice()
        const next = current.map((value, i) => value - correction[i])
        const estimate = evaluate(next, false, correction)
        if (!estimate.valid || !(estimate.norm < check.norm)) break
        for (let i = 0; i < n; i++) axes[i].correct(-correction[i])
      }
      return true
    }
    if (!solveDirection(trial)) return false
    // Evaluate each step from the last accepted speed. Reconstructing it
    // from rounded impulse totals can erase the update on a light body.
    const direction = error.slice()
    let accepted = false
    for (let halvings = 0; halvings <= 6; halvings++) {
      const candidate = trial.map((x, i) => x - direction[i])
      if (evaluate(candidate, false, direction).norm < norm) {
        baseSpeed.set(velocity)
        trial = candidate
        accepted = true
        break
      }
      for (let i = 0; i < n; i++) direction[i] *= 0.5
    }
    if (!accepted) return false
  }
  return false
}
