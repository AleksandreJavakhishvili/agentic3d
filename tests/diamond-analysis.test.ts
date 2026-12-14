import assert from 'node:assert/strict'
import test from 'node:test'
import { PNG } from 'pngjs'
import { analyzeCut } from '../src/diamond/analysis.js'
import { ring } from '../src/ring.js'
import type { Geometry } from '../src/types.js'

// Flat table above two 45-degree pavilion facets that meet along Y.
const prism: Geometry = {
  positions: [-1, -1, 0, 1, -1, 0, 0, -1, -1, -1, 1, 0, 1, 1, 0, 0, 1, -1],
  indices: [0, 1, 4, 0, 4, 3, 0, 2, 1, 3, 4, 5, 0, 3, 5, 0, 5, 2, 1, 2, 5, 1, 5, 4],
}

test('a right-angle prism switches from leakage to two internal reflections at the critical angle', () => {
  const low = analyzeCut(prism, { ior: 1.4, size: 64 })
  const high = analyzeCut(prism, { ior: 1.5, size: 64 })
  assert.equal(low.leakageFraction, 1)
  assert.equal(high.returnFraction, 1)
  assert.equal(high.trappedFraction, 0)
})

const brilliant = ring({}).meshes.brilliant
test('face-up brilliant returns most rays at diamond IOR and leaks all at unit IOR', () => {
  const options = { ior: 2.417, size: 160 }
  const result = analyzeCut(brilliant, options)
  assert.ok(result.returnFraction > 0.9)
  assert.ok(result.leakageFraction > 0)
  assert.deepEqual(analyzeCut(brilliant, options), result)
  assert.equal(analyzeCut(brilliant, { ior: 1, size: 64 }).leakageFraction, 1)
})

test('PNG colors match the projected fractions excluding the background', () => {
  // A narrower escape cone exercises the reflection limit.
  const result = analyzeCut(brilliant, { ior: 3, size: 64 })
  const { width, height, data } = PNG.sync.read(result.map)
  assert.equal(width, 64)
  assert.equal(height, 64)
  const pixels = Array.from({ length: width * height }, (_, i) => data.readUInt32BE(i * 4))
  const count = (rgba: number) => pixels.filter((pixel) => pixel === rgba).length
  assert.equal(pixels[0], 0x0c1220ff)
  const total = pixels.length - count(0x0c1220ff)
  assert.ok(total > 0)
  assert.ok(result.trappedFraction > 0)
  assert.equal(result.returnFraction, count(0x22d3eeff) / total)
  assert.equal(result.leakageFraction, count(0xfb923cff) / total)
  assert.equal(result.trappedFraction, count(0xa855f7ff) / total)
  assert.ok(
    Math.abs(result.returnFraction + result.leakageFraction + result.trappedFraction - 1) < 1e-12,
  )
})
