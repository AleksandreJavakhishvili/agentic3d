// Compare with a trusted pre-migration checkout, including its own compiled addon.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Quaternion, Vector3 } from 'three'
import {
  sphereEntry,
  boxEntry,
  boxPathEntry,
  cylinderEntry,
  obliqueCylinder,
} from '../../src/physics/crossing-path.ts'
import { skewCylinderEntry, skewDirection } from '../../src/physics/cylinder-pair.ts'
import { meshEntry } from '../../src/physics/mesh-contact.ts'

import { axesOf } from '../../src/physics/contact.ts'

// The host transforms paths in place when the box is oblique.
function tilted(api) {
  return (a, b, p, v, curve, entry) => api(a, b, p.clone(), v.clone(), curve.clone(), entry)
}
const current = {
  cylinderEntry,
  tilted(a, b, p, v, curve, entry) {
    const edges = axesOf(a.inverse.clone().multiply(b.orientation)).map((e, i) =>
      e.multiplyScalar(b.instance.half.getComponent(i)),
    )
    const local = (q) => q.clone().applyQuaternion(a.inverse)
    return obliqueCylinder(local(p), local(v), local(curve), a.instance.half, edges, entry)
  },
  sphereEntry,
  boxEntry,
  boxPathEntry,
  skewCylinderEntry,
  meshEntry,
}
async function prior(dir) {
  const read = (name) => import(pathToFileURL(resolve(dir, 'src/physics', name + '.ts')).href)
  return {
    ...(await read('sphere-entry')),
    cylinderEntry: (await read('cylinder-crossing')).cylinderEntry,
    tilted: tilted((await read('cylinder-crossing')).cylinderCrossing),
    ...(await read('cylinder-pair')),
    ...(await read('mesh-contact')),
  }
}
const reference = process.argv[2] ? await prior(process.argv[2]) : undefined
let seed = 591
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 4294967296
}
const vector = (size = 1) =>
  new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(size)
function body(position, cylinder) {
  const orientation = new Quaternion().setFromAxisAngle(vector().normalize(), random() * 6)
  const half = vector().addScalar(1)
  return {
    position,
    orientation,
    inverse: orientation.clone().invert(),
    instance: { half },
    bound: half.length() * 2,
    radius: 0,
    cylinder,
  }
}
const report = {}
const cases = []
function compare(name, ...args) {
  const t = current[name](...args)
  const r = (report[name] ??= { queries: 0, hits: 0, maxError: 0 })
  r.queries++
  if (t !== undefined) {
    assert.ok(Number.isFinite(t) && t >= 0)
    r.hits++
  }
  if (!reference) return
  const old = reference[name](...args)
  assert.equal(t === undefined, old === undefined, name + ' hit classification at ' + r.queries)
  if (t !== undefined) {
    r.maxError = Math.max(r.maxError, Math.abs(t - old))
    assert.ok(r.maxError < 1e-11, name + ' drift at ' + r.queries + ' = ' + r.maxError)
  }
}
for (let i = 0; i < 4000; i++) {
  const p = vector(7),
    v = vector(10),
    a = i % 2 ? vector(6) : new Vector3()
  const r = 0.1 + random(),
    half = vector().addScalar(1),
    entry = i % 3 === 0
  compare('sphereEntry', p, v, a, r, 0, i % 5 === 0 ? 0.7 : 1)
  compare('boxEntry', p, v, a, r, half, entry)
  compare('boxPathEntry', p, v, a, r, half, 1 + random() * 5)
  const first = body(p, true),
    second = body(new Vector3(), true)
  const axis = (b) => new Vector3(0, 0, 1).applyQuaternion(b.orientation)
  const u = skewDirection(axis(first), axis(second))
  if (u) {
    compare('skewCylinderEntry', first, second, p, v, a, u, entry)
    cases.push([first, second, p, v, a, u, entry])
  }
  second.instance.contactMesh = { positions: [-4, -3, 0, 4, -3, 0, 0, 4, 0], indices: [0, 1, 2] }
  first.cylinder = i % 4 < 2
  compare('meshEntry', second, first, v, a)
  compare(
    'cylinderEntry',
    p,
    v,
    a,
    half.x,
    half.z,
    i % 2 ? r : 0,
    i % 2 ? 0 : half.y,
    i % 2 ? 0 : r,
    entry,
  )
  compare('tilted', first, { ...second, cylinder: false }, p, v, a, entry)
}
for (const row of Object.values(report)) assert.ok(row.hits > 0 && row.hits < row.queries)
console.log(JSON.stringify({ compared: !!reference, report }))
assert.deepEqual(
  Object.values(report).map((row) => row.hits),
  [66, 360, 794, 428, 448, 344, 447],
)
const solvers = reference ? [reference, current] : [current]
const trials = solvers.map(() => [])
for (let j = 0; j < 9; j++) {
  for (let k = 0; k < solvers.length; k++) {
    const i = (j + k) % solvers.length
    const query = solvers[i].skewCylinderEntry
    let count = 0
    const start = performance.now()
    for (const args of cases) if (query(...args) !== undefined) count++
    const duration = performance.now() - start
    assert.equal(count, report.skewCylinderEntry.hits)
    if (j >= 2) trials[i].push(duration)
  }
}
for (const [i, api] of solvers.entries()) {
  console.log(
    JSON.stringify({
      implementation: api === current ? 'current' : 'reference',
      skewMedianMs: trials[i].sort((a, b) => a - b)[3],
    }),
  )
}
