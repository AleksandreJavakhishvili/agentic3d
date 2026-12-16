import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkFootprintFriction as check } from '../src/support-friction.js'

type XY = [number, number]
const rectangle: XY[] = [
  [-12, -9],
  [12, -9],
  [12, 9],
  [-12, 9],
]

function verify(polygon: XY[], pressure: XY, normal: number, shear: XY, yaw: number, mu: number) {
  const result = check(polygon, pressure, normal, shear, yaw, mu)
  if (result.status !== 'feasible')
    assert.fail(JSON.stringify({ pressure, normal, shear, yaw, mu, result }))
  assert.ok(result.contacts.length <= 6)
  let x = 0,
    y = 0,
    z = 0,
    mx = 0,
    my = 0,
    mz = 0
  for (const {
    pointXY,
    forceN: [u, v, w],
  } of result.contacts) {
    assert.ok(polygon.includes(pointXY))
    assert.ok(w >= 0 && Math.hypot(u, v) <= mu * w + 1e-12)
    const dx = pointXY[0] - pressure[0],
      dy = pointXY[1] - pressure[1]
    x += u
    y += v
    z += w
    mx += dy * w
    my -= dx * w
    mz += dx * v - dy * u
  }
  assert.ok(Math.hypot(x - shear[0], y - shear[1], z - normal) < 1e-8)
  assert.ok(Math.hypot(mx, my, mz - yaw) < 1e-7)
}

test('pure yaw capacity uses the actual loaded footprint including its boundary', () => {
  for (const sign of [-1, 1]) {
    verify(rectangle, [0, 0], 1, [0, 0], sign * 7.5, 0.5)
    verify(rectangle, [12, 0], 1, [0, 0], sign * 4.5, 0.5)
    assert.equal(check(rectangle, [0, 0], 1, [0, 0], sign * 7.501, 0.5).status, 'infeasible')
    assert.equal(check(rectangle, [12, 0], 1, [0, 0], sign * 4.501, 0.5).status, 'infeasible')
    assert.equal(check(rectangle, [12, 9], 1, [0, 0], sign * 0.01, 0.5).status, 'infeasible')
  }
  assert.equal(check(rectangle, [0, 0], 1, [0, 0], 0.01, 0).status, 'infeasible')
})

test('a separating plane excludes combined shear and twist even when each alone fits', () => {
  verify(rectangle, [0, 0], 1, [0.49, 0], 0.7, 0.5)
  const result = check(rectangle, [0, 0], 1, [0.49, 0], 2, 0.5)
  if (result.status !== 'infeasible' || !('separator' in result)) assert.fail(JSON.stringify(result))
  const [a, b, c, d, e] = result.separator
  const target = c * 0.98 + (e * 2) / 7.5
  assert.ok(result.gap > 0)
  for (const [x, y] of rectangle) {
    // Independently lower-bound all possible contact contributions.
    const slack = (a * x) / 15 + (b * y) / 15 - target
    assert.ok(slack > 0 && slack ** 2 > (c - (e * y) / 15) ** 2 + (d + (e * x) / 15) ** 2)
  }
})

test('recover saturated traction just inside a rectangle edge', () => {
  // Keep the Linux failure independent of platform rounding in the random load generator.
  verify(
    rectangle,
    [9.073996192984158, 8.999999973676507],
    0.41701885346477274,
    [0.3335754397324142, -0.1349663186970319],
    -1.549491576725285,
    1,
  )
})

test('recover forces for 10,000 rectangle loads and 1,000 irregular patches', () => {
  let seed = 5
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
  for (let k = 0; k < 11000; k++) {
    const saturated = k >= 5000 && k < 10000
    const count = 3 + (k % 9)
    const polygon: XY[] =
      k < 10000
        ? rectangle
        : Array.from({ length: count }, (_, i) => {
            const angle = (2 * Math.PI * (i + random() * 0.5)) / count
            return [30 + 12 * Math.cos(angle), -50 + 5 * Math.sin(angle)]
          })
    let n = 0,
      x = 0,
      y = 0,
      u = 0,
      v = 0,
      t = 0
    const weights = polygon.map(() => random() ** (saturated ? 5 : 1))
    for (const [i, [a, b]] of polygon.entries()) {
      const w = weights[i],
        angle = random() * 2 * Math.PI,
        s = saturated ? w : w * random(),
        r = s * Math.cos(angle),
        q = s * Math.sin(angle)
      n += w
      x += a * w
      y += b * w
      u += r
      v += q
      t += a * q - b * r
    }
    verify(polygon, [x / n, y / n], n, [u, v], t - (x * v - y * u) / n, 1)
  }
})

test('native and WebAssembly enforce the same patch limits under shear and yaw', () => {
  const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
  const patches = [
    {
      object: 'left',
      cap: 0.41,
      points: [
        [-12, -9],
        [-8, -9],
        [-8, 9],
        [-12, 9],
      ] as XY[],
    },
    {
      object: 'right',
      cap: 1,
      points: [
        [8, -9],
        [12, -9],
        [12, 9],
        [8, 9],
      ] as XY[],
    },
  ]
  for (const mu of [0.86, 1.2]) {
    const shear: XY = [0.02, 0.01]
    const yaw = 4 * Math.PI
    const actual = check(rectangle, [0, 0], 1, shear, yaw, mu, undefined, patches)
    const web = check(rectangle, [0, 0], 1, shear, yaw, mu, wasm, patches)
    assert.equal(actual.status, mu === 0.86 ? 'infeasible' : 'feasible')
    assert.equal(web.status, actual.status)
    for (const result of [actual, web]) {
      if (result.status !== 'feasible') continue
      const totals = [0, 0, 0, 0, 0, 0]
      for (const patch of patches) {
        let normal = 0
        for (const {
          object,
          pointXY,
          forceN: [u, v, f],
        } of result.contacts) {
          if (object !== patch.object) continue
          assert.ok(patch.points.includes(pointXY))
          assert.ok(f >= 0 && Math.hypot(u, v) <= mu * f + 1e-12)
          const [x, y] = pointXY
          normal += f
          ;[u, v, f, x * f, y * f, x * v - y * u].forEach((a, i) => (totals[i] += a))
        }
        assert.ok(normal <= patch.cap + 1e-10)
      }
      ;[...shear, 1, 0, 0, yaw].forEach((v, i) => assert.ok(Math.abs(totals[i] - v) < 1e-7))
    }
  }
})
