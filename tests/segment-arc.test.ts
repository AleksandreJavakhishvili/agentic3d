import './isolated.js'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixedBatch } from '../src/physics/rigid-runtime.js'
import { rigidWasmFile } from '../src/portable/files.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const batches = [undefined, wasm].map((m) => fixedBatch('segment_arc_v1', 54, m))
const quarter = [0, 0, Math.SQRT1_2, Math.SQRT1_2]

function fixture(kind = 1) {
  const p = new Float64Array(54)
  p[0] = kind
  p[7] = p[17] = p[38] = p[45] = 1
  p.set([1, 1, 1], 8)
  p.set([4, 4, 0], 1)
  p.copyWithin(11, 1, 4)
  p[30] = 1
  p[33] = 10
  p.set(quarter, 35)
  return p
}
function check(p: Float64Array, expected = 1) {
  const results = batches.map((b) => {
    b.packet.set(p)
    assert.equal(b.run(), expected)
    assert.deepEqual(b.packet.slice(0, 46), p.slice(0, 46))
    if (expected !== 1) assert.deepEqual(b.packet, p)
    return b.packet.slice(46)
  })
  assert.deepEqual(results[0], results[1])
  return results[0]
}
function near(a: number, b: number, epsilon = 1e-9) {
  assert.ok(Math.abs(a - b) < epsilon, `${a} differs from ${b}`)
}

test('a rotating beam touches the tangent of a sphere, cylinder and square corner', () => {
  for (const kind of [0, 1, 2]) {
    const p = fixture(kind)
    const [time, distance, x, y, z, nx, ny, nz] = check(p)
    near(
      time,
      kind === 0 ? (2 * Math.atan2(3, 5)) / Math.PI : 0.5 - (2 * Math.asin(1 / Math.sqrt(32))) / Math.PI,
    )
    near(distance, kind === 0 ? Math.sqrt(34) : Math.sqrt(31))
    near(Math.hypot(x, y, z), distance)
    near(Math.hypot(nx, ny, nz), 1)
    near(x * nx + y * ny, 0)
    p[33] = 4
    check(p, 0)
  }
})

test('ball on an offset pivot sweeps through a sphere even when its chord misses', () => {
  const p = fixture()
  p.set([4, 0, 0], 21)
  p.set([-4, 4, 0], 24)
  p.set([4, 0, 0], 39)
  p.set(quarter, 42)
  p.set([0, 0, 0, 1], 35)
  p[33] = 0
  p[34] = 0.25
  p.fill(0.5, 8, 11)
  const center = 4 * Math.SQRT1_2
  p.set([center, center, 0], 1)
  p.copyWithin(11, 1, 4)
  const [t, d, x, y] = check(p)
  near(t, 0.5 - (4 * Math.asin(0.75 / 8)) / Math.PI)
  near(d, 0)
  near(Math.hypot(x - center, y - center), 0.5)
  p.fill(0, 39, 42)
  check(p, 0)
})

test('target orbit, opposite quaternion signs and common translation preserve the hit', () => {
  const p = fixture()
  p.set([4, 0, 0], 1)
  p.set([0, 4, 0], 11)
  p.set(quarter, 14)
  p.set([4, 0, 0], 18)
  p.set([4 * Math.SQRT1_2, 4 * Math.SQRT1_2, 0], 21)
  p[33] = 0
  const a = check(p)
  near(a[0], 0.5 - (4 * Math.asin(1 / 8)) / Math.PI)
  p.set(
    quarter.map((x) => -x),
    14,
  )
  p[11] += 100
  p[24] += 100
  const b = check(p)
  near(b[0], a[0])
  near(b[2], a[2] + 100 * a[0])
})

test('initial overlap, malformed poses and invalid dimensions cannot emit a stale hit', () => {
  const p = fixture()
  check(p)
  p[0] = 3
  check(p, -1)
  p[0] = 1
  p[33] = -1
  check(p, -1)
  p[33] = 5
  p[7] = 0
  check(p, -1)
  p[7] = 1
  p[1] = p[2] = 0
  check(p, 0)
  p[30] = NaN
  check(p, -1)
})
