import { solveFriction } from './rigid-runtime.js'
import { impulseResidual, normalGroups, type ElasticRow } from './normal-block.js'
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
  let band = 2
  for (const row of ordered) {
    const i = axes.length
    axes.push(row.normal)
    if ('friction' in row) {
      contacts.push({ row, i })
      axes.push(row.u, row.v)
    } else locks.push({ row, i })
    const last = axes.length - 1
    for (const body of [row.normal.a, row.normal.b]) {
      if (!body.invMass || shared.has(body)) continue
      const start = first.get(body)
      if (start === undefined) first.set(body, i)
      else band = Math.max(band, last - start)
    }
  }
  return { axes, contacts, locks, band }
}

// Semismooth Newton solve of the normal half-line and tangential disk
// projections. Work on trial totals until the entire group passes.
export function refineFriction(
  rows: Contact[],
  stats?: { peakFrictionEntries: number; frictionBudgetHits: number },
  joints: ElasticRow[] = [],
) {
  if (!rows.length && !joints.length) return false
  const plan = frictionLayout(rows, joints)
  if (!plan) {
    if (stats) stats.frictionBudgetHits++
    return false
  }
  const { shared } = plan
  const n = plan.axes.length
  const { axes, contacts, locks, band } = plan

  // ABI v1: dimensions, 22 scalars per axis (19 geometry + 3 law),
  // accumulated impulses, measured speeds, then output increments.
  const ids = new Map<Body, number>()
  for (const body of shared) ids.set(body, ids.size + 1)
  const packet = new Float64Array(4 + 25 * n)
  packet.set([n, band, shared.size, 1])
  const state = 4 + 22 * n
  for (let i = 0; i < n; i++) axes[i].packAxis(packet, 4 + 22 * i, ids)
  for (const { row, i } of contacts) {
    const at = 4 + 22 * i + 19
    packet[at] = 1
    packet[at + 1] = row.friction
    packet[at + 2] = row.step
  }
  for (const { row, i } of locks) {
    const at = 4 + 22 * i + 19
    packet[at + 1] = row.bilateral ? (row.maxImpulse ?? Infinity) : -1
    packet[at + 2] = row.compliance
  }
  // Re-measure from bodies between refinements. Tiny corrections can
  // survive on light bodies even when rounded away in accumulated loads.
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < n; i++) packet[state + i] = axes[i].total()
    for (const { row, i } of contacts) {
      const offset = state + n + i
      packet[offset] = row.normal.speed() - row.target
      packet[offset + 1] = row.u.speed()
      packet[offset + 2] = row.v.speed()
    }
    for (const { row, i } of locks) packet[state + n + i] = -impulseResidual(row)
    const result = solveFriction(packet, pass !== 0)
    if (stats)
      stats.peakFrictionEntries = Math.max(stats.peakFrictionEntries, result < -2 ? -result - 3 : result)
    if (result < 0) return pass !== 0
    for (let i = 0; i < n; i++) axes[i].correct(packet[state + 2 * n + i])
  }
  return true
}

// Both the contact-only solver and coupled velocity corrections must
// use the same bandwidth, hub selection and allocation budget.
export function frictionLayout(rows: Contact[], joints: ElasticRow[]) {
  const shared = new Set<Body>()
  let plan = layout(rows, joints, shared)
  const n = plan.axes.length
  const budget = Math.max(72 ** 3, n * 32 ** 2)
  // The reduction skips zero entries in the impulse response. Each
  // axis has at most two endpoints, hence at most 12 active columns.
  const work = (band: number, width: number, direct: number) =>
    n * ((band + 1) ** 2 + width * (2 * (band + 1) + Math.min(width, 12))) + (width + direct) ** 3
  let width = 0
  let direct = 0
  // Each shared body contributes six velocity components. Charge the
  // local band, border columns and dense reduced solve before allocating.
  while (true) {
    const over = work(plan.band, width, direct) > budget
    const hub = over ? busiestBody(plan.axes, shared) : bridgeBody(plan.axes, shared)
    if (!over && !hub) break
    if (!hub || work(0, width + 6, direct) > budget) {
      return undefined
    }
    shared.add(hub)
    width += 6
    plan = layout(rows, joints, shared)
    direct = 0
    for (const { a, b } of plan.axes)
      if ((!a.invMass || shared.has(a)) && (!b.invMass || shared.has(b))) direct++
  }
  return { ...plan, shared }
}
