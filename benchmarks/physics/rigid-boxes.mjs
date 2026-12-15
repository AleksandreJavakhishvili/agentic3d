import { Vector3, Quaternion } from 'three'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as rust from '../../src/physics/box-contact.ts'
// Optional argument points at an earlier studio checkout with dependencies installed.
const old = process.argv[2]
  ? await import(pathToFileURL(resolve(process.argv[2], 'src/physics/box-contact.ts')).href)
  : undefined
let seed = 325
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const vec = () => new Vector3(random() - 0.5, random() - 0.5, random() - 0.5)
function body() {
  return {
    position: vec().multiplyScalar(4),
    orientation: new Quaternion().setFromAxisAngle(vec().normalize(), random() * 6),
    instance: { half: vec().addScalar(1) },
  }
}
let hits = 0,
  points = 0,
  entries = 0
const pairs = []
for (let i = 0; i < 20000; i++) {
  const a = body(),
    b = body()
  if (i % 7 === 0) b.orientation.copy(a.orientation)
  if (i % 9 === 0) b.position.copy(a.position)
  if (i % 5 === 0) {
    a.position.x += 1e7
    b.position.x += 1e7
  }
  const v = vec().multiplyScalar(7),
    curve = vec().multiplyScalar(i % 2 ? 7 : 0)
  const args = [a, b, i % 4 !== 0, i % 3 === 0 ? 0.03 : 0]
  const c = rust.boxContact(...args)
  if (old) assert.deepEqual(c, old.boxContact(...args))
  const gap = rust.boxPairGap(a, b)
  if (old) assert.deepEqual(gap, old.boxPairGap(a, b))
  assert.equal(!!c, gap.gap <= 2e-8)
  const t = rust.boxPairEntry(a, b, v, curve, i % 5 === 0)
  if (old) assert.equal(t, old.boxPairEntry(a, b, v, curve, i % 5 === 0))
  if (c) {
    hits++
    points += c.points.length
  }
  if (t) entries++
  pairs.push([a, b, v, curve, i % 5 === 0])
}
assert.deepEqual({ hits, points, entries }, { hits: 10992, points: 22906, entries: 1482 })
console.log(JSON.stringify({ pairs: pairs.length, hits, points, entries }))
const cases = old
  ? [
      ['reference', old],
      ['current', rust],
    ]
  : [['current', rust]]
const times = cases.map(() => [])
const sweeps = cases.map(() => [])
for (let j = 0; j < 15; j++) {
  for (let k = 0; k < cases.length; k++) {
    const id = (j + k) % cases.length
    const api = cases[id][1]
    let sum = 0
    const start = performance.now()
    for (const [a, b] of pairs) sum += api.boxContact(a, b)?.points.length ?? 0
    const elapsed = performance.now() - start
    assert.equal(sum, 30503)
    if (j >= 4) times[id].push(elapsed)
    let count = 0
    const sweepStart = performance.now()
    for (const [a, b, v, curve, entry] of pairs)
      if (api.boxPairEntry(a, b, v, curve, entry) !== undefined) count++
    const duration = performance.now() - sweepStart
    assert.equal(count, entries)
    if (j >= 4) sweeps[id].push(duration)
  }
}
for (const [i, [implementation]] of cases.entries()) {
  console.log(
    JSON.stringify({
      implementation,
      sweepMedianMs: sweeps[i].sort((a, b) => a - b)[5],
      medianMs: times[i].sort((a, b) => a - b)[5],
    }),
  )
}
