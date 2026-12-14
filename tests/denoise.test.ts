import { test } from 'node:test'
import assert from 'node:assert/strict'
import { denoise } from '../src/denoise.js'

test('reduces flat HDR noise without changing the mean, counts or input', () => {
  const width = 47,
    height = 31
  const data = new Float32Array(width * height * 4)
  let seed = 42
  const base = [4, 2, 1]
  for (let i = 0; i < data.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      data[i + k] = base[k] * (0.75 + (0.5 * seed) / 2 ** 32)
    }
    data[i + 3] = i % 12 ? 8 : 4
  }
  const original = data.slice()
  const output = denoise(data, width, height)
  assert.deepEqual(data, original)
  assert.deepEqual(output, denoise(original, width, height))
  for (let k = 0; k < 3; k++) {
    let before = 0,
      after = 0,
      drift = 0
    for (let i = k; i < data.length; i += 4) {
      before += (data[i] - base[k]) ** 2
      after += (output[i] - base[k]) ** 2
      drift += output[i] - data[i]
    }
    assert.ok(after < before * 0.15)
    assert.ok(Math.abs(drift) < width * height * base[k] * 0.01)
  }
  for (let i = 3; i < data.length; i += 4) assert.equal(output[i], data[i])
})

test('preserves a sharp HDR step and a thin highlight without clipping', () => {
  const input = new Float32Array(15 * 4)
  for (let x = 0; x < 15; x++) {
    const value = x === 2 || x >= 9 ? 32 : 0.01
    input.set([value, value, value, 16], 4 * x)
  }
  const output = denoise(input, 15, 1)
  for (let i = 0; i < input.length; i++) assert.ok(Math.abs(input[i] - output[i]) < 0.02)
})

test('keeps equal-luminance red and green distinct with unknown counts', () => {
  const data = new Float32Array(8 * 4)
  for (let y = 0; y < 8; y++) data.set(y < 4 ? [1, 0, 0, 0] : [0, 0.2126 / 0.7152, 0, 0], y * 4)
  const output = denoise(data, 1, 8)
  for (let i = 0; i < data.length; i++) assert.ok(Math.abs(data[i] - output[i]) < 0.001)
})

test('uses sample confidence and filters frames with all counts unset', () => {
  const data = new Float32Array([1, 1, 1, 0, 1.2, 1.2, 1.2, 0])
  const output = denoise(data, 2, 1)
  assert.ok(output[0] > 1.05 && output[4] < 1.15)
  assert.equal(output[3], 0)
  data[3] = 64
  data[7] = 1
  assert.ok(denoise(data, 2, 1)[4] < 1.01)
})
