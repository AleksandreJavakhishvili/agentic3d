import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filmic } from '../src/filmic.js'

const gray = (x: number) => filmic(x, x, x)[0]

test('neutral ramp stays neutral and rises continuously across 32 stops', () => {
  assert.deepEqual(filmic(0, 0, 0), [0, 0, 0])
  let previous = 0
  for (let i = -320; i <= 192; i++) {
    const x = 2 ** (i / 16)
    const [r, g, b] = filmic(x, x, x)
    assert.equal(r, g)
    assert.equal(g, b)
    assert.ok(r > previous && r < 1)
    previous = r
  }
})

test('shadow detail and midtone contrast survive the renderer exposure scale', () => {
  assert.ok(gray(0.005) > 0.003)
  assert.ok(gray(0.01) - gray(0.005) > 0.004)
  const middle = 0.73 * 0.18
  assert.ok(gray(middle) > 0.15 && gray(middle) < 0.2)
  assert.ok(gray(middle * 2) - gray(middle / 2) > 0.25)
  assert.ok(gray(0.73) > 0.65 && gray(0.73) < 0.8)
})

test('successive highlight stops retain progressively less contrast without clipping', () => {
  let previous = 1
  for (let x = 1; x <= 32; x *= 2) {
    const gain = gray(x * 2) - gray(x)
    assert.ok(gain > 0.002 && gain < previous)
    previous = gain
  }
})

test('saturated hues retain channel spacing ratios and soften in bright light', () => {
  for (const [high, mid, low] of [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    let saturation = 1
    for (const x of [0.05, 0.73, 2, 8, 64]) {
      const rgb = [0, 0, 0]
      rgb[high] = x
      rgb[mid] = 0.35 * x
      rgb[low] = 0.05 * x
      const out = filmic(rgb[0], rgb[1], rgb[2])
      const range = out[high] - out[low]
      assert.ok(Math.abs((out[mid] - out[low]) / range - 0.3 / 0.95) < 1e-12)
      assert.ok(range / out[high] < saturation)
      saturation = range / out[high]
      if (x === 0.73) assert.ok(saturation > 0.85 && saturation < 0.95)
    }
    assert.ok(saturation < 0.05)
  }
})

test('invalid and extreme radiance always produces finite display values', () => {
  const values = [-Infinity, -1, NaN, 0, Number.MIN_VALUE, 1, Number.MAX_VALUE, Infinity]
  for (const r of values) {
    for (const g of values) {
      for (const b of values) {
        for (const v of filmic(r, g, b)) assert.ok(Number.isFinite(v) && v >= 0 && v <= 1)
      }
    }
  }
})
