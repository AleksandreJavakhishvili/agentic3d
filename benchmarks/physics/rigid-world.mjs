// Optional trusted d2b8d61 checkout with the matching compiled native addon.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Quaternion, Vector3 } from 'three'
import { rigidCrossings } from '../../src/physics/rigid-crossing.ts'

const old = process.argv[2]
  ? (await import(pathToFileURL(resolve(process.argv[2], 'src/physics/rigid-crossing.ts')).href))
      .rigidCrossings
  : undefined
let seed = 711
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const vector = (size) => new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(size)
function body(i, fixed, shape) {
  const orientation = new Quaternion().setFromAxisAngle(vector(1).normalize(), random() * 6)
  const half = vector(0.6).addScalar(0.8)
  const radius = shape === 0 ? half.x : 0
  return {
    instance: { owner: String(i), half, config: { type: fixed ? 'fixed' : 'dynamic', ccd: true } },
    orientation,
    inverse: orientation.clone().invert(),
    radius,
    cylinder: shape === 2,
    bound: radius || half.length() * 1.5,
    enabled: true,
    groups: 65537,
    invMass: fixed ? 0 : 1,
    position: vector(7),
    velocity: vector(8),
    acceleration: vector(6),
    spin: new Vector3(),
  }
}
function build(fixed, movers, entry) {
  const root = (b) => b
  const excluded = new Map(
    movers.length > 1
      ? [
          [String(fixed.length), new Set(['0'])],
          ['0', new Set([String(fixed.length)])],
        ]
      : [],
  )
  const skip = (a, b) => excluded.get(a.instance.owner)?.has(b.instance.owner)
  const current = rigidCrossings(fixed, movers, root, excluded, entry)
  const reference = old?.(fixed, movers, root, skip, entry)
  const unexpected = () => {
    throw Error('Unexpected rotation')
  }
  const sample = (fn) => () => fn(1, unexpected, true)
  return reference ? [sample(reference), sample(current)] : [sample(current)]
}

let hits = 0,
  witnesses = 0,
  maxError = 0
for (let i = 0; i < 4000; i++) {
  const n = i % 8 === 0 ? 10 : 2
  const bodies = Array.from({ length: n }, (_, j) => body(j, j === 0, (i + j * (i % 5)) % 3))
  const [first, ...rest] = bodies
  const runs = build([first], rest, i % 7 < 3)
  if (i % 4 === 0) rest[0].groups = 131074
  if (i % 11 === 0) rest[0].enabled = false
  const result = runs.at(-1)()
  if (result) hits++
  if (result?.witness) witnesses++
  if (old) {
    const baseline = runs[0]()
    assert.equal(result?.counter, baseline?.counter, 'split type at ' + i)
    assert.deepEqual(result?.witness, baseline?.witness)
    if (result) maxError = Math.max(maxError, Math.abs(result.fraction - baseline.fraction))
    assert.ok(maxError < 1e-11, 'time mismatch at ' + i)
  }
}
assert.deepEqual({ hits, witnesses }, { hits: 526, witnesses: 69 })
console.log({ hits, witnesses, maxError: old ? maxError : undefined, compared: !!old })
for (const [name, n, spacing, passes] of [
  ['small', 4, 3, 2000],
  ['direct', 32, 2, 300],
  ['sparse', 256, 30, 100],
  ['dense', 96, 0.4, 20],
]) {
  const bodies = Array.from({ length: n }, (_, i) => {
    const b = body(i, i < n / 2, i % 2)
    b.position.set((i % (n / 2)) * spacing, i < n / 2 ? 0 : 4, 0)
    b.velocity.set(0, -8, 0)
    b.acceleration.set(0, 0, 0)
    return b
  })
  const runs = build(bodies.slice(0, n / 2), bodies.slice(n / 2), true)
  const times = runs.map(() => [])
  const expected = runs[0]().fraction
  for (let j = 0; j < 12; j++) {
    for (let k = 0; k < runs.length; k++) {
      const id = (j + k) % runs.length
      const run = runs[id]
      const start = performance.now()
      let checksum = 0
      for (let i = 0; i < passes; i++) checksum += run().fraction
      const cost = ((performance.now() - start) * 1000) / passes
      assert.ok(Math.abs(checksum / passes - expected) < 1e-11)
      if (j >= 3) times[id].push(cost)
    }
  }
  const medians = times.map((t) => +t.sort((a, b) => a - b)[4].toFixed(3))
  console.log({ name, n, referenceUs: old ? medians[0] : undefined, currentUs: medians.at(-1) })
}
