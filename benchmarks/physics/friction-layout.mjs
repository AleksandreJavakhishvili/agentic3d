// Compare complete corrections against a trusted checkout with its own addon.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Vector3 } from 'three'
import { sphere } from '../../verification/central.ts'
import { constraint, impulseRow } from '../../src/physics/impulse.ts'
import { refineFriction } from '../../src/physics/friction-block.ts'

if (!process.argv[2]) throw Error('Pass a trusted baseline studio checkout')
const old = await import(pathToFileURL(resolve(process.argv[2], 'src/physics/friction-block.ts')).href)
function trial(seed, solve) {
  let state = seed
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  const count = 2 + (seed % 40)
  const bodies = Array.from({ length: count + 3 }, (_, i) => {
    const b = sphere(0.5 + random(), i - count)
    b.radius = 0
    b.velocity.y = random() - 0.5
    if (i === 0 && seed % 3 === 0) {
      b.invMass = 0
      b.invInertia.setScalar(0)
    }
    return b
  })
  const rows = [],
    joints = []
  for (let i = 0; i < count; i++) {
    const a = bodies[i + 2]
    // Chains, stars, a pair of hubs with a bridge, and repeated endpoints.
    const b = bodies[[i + 1, 0, i % 2, 1][seed % 4]]
    const point = new Vector3(0, random() * 0.1, 0)
    const axis = new Vector3(1, 0, 0)
    if (seed % 5 === 0 && i % 4 === 0) {
      joints.push({
        normal: impulseRow(b, a, point, point, axis),
        target: 0,
        bilateral: true,
        compliance: 0.01,
      })
    } else {
      const row = constraint(b, a, point, axis, random(), 0, 0)
      row.normal.apply(random() / 10)
      rows.push(row)
    }
  }
  if (seed % 4 === 2) {
    for (const hub of [0, 1])
      rows.push(constraint(bodies[hub], bodies.at(-1), new Vector3(), new Vector3(1, 0, 0), 0.2, 0, 0))
  }
  if (seed % 4 === 3)
    for (let i = 0; i < count; i++)
      rows.push(constraint(bodies[0], bodies[1], new Vector3(), new Vector3(1, 0, 0), 0.5, 0, 0))
  if (seed % 7 === 0) rows.reverse()
  const stats = { peakFrictionEntries: 0, frictionBudgetHits: 0 }
  const accepted = solve(rows, stats, joints)
  return {
    accepted,
    stats,
    velocities: bodies.map((b) => [...b.velocity, ...b.spin]),
    loads: [...rows.flatMap((r) => [r.normal, r.u, r.v]), ...joints.map((r) => r.normal)].map((axis) =>
      axis.total(),
    ),
  }
}
let accepted = 0,
  overBudget = 0
const cases = 200
for (let seed = 1; seed <= cases; seed++) {
  const result = trial(seed, refineFriction)
  assert.deepEqual(result, trial(seed, old.refineFriction), 'seed ' + seed)
  accepted += Number(result.accepted)
  overBudget += result.stats.frictionBudgetHits
}
assert.ok(accepted > 0 && overBudget > 0)
console.log(JSON.stringify({ cases, accepted, overBudget, rejected: cases - accepted - overBudget }))
