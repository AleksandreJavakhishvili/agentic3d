import assert from 'node:assert/strict'
import test from 'node:test'
import { PNG } from 'pngjs'
import { edgeContrast } from './contrast.mjs'

function png(width, pixels) {
  const image = new PNG({ width, height: pixels.length / width })
  pixels.forEach((pixel, i) => {
    const rgb = Array.isArray(pixel) ? pixel : [pixel, pixel, pixel]
    image.data.set([...rgb, 255], 4 * i)
  })
  return image
}

test('identical gradients preserve contrast despite a brightness offset', () => {
  const target = png(3, [0, 24, 0])
  const image = png(3, [24, 48, 24])
  assert.deepEqual(edgeContrast(image, target), { slope: 1, reversed: 0, mae: 0 })
})

test('weights slope by reference energy and counts only strict reversals', () => {
  const target = png(2, [0, 24, 96, 24])
  const image = png(2, [48, 60, 24, 24])
  // The qualifying gradients are 24, 96, -72 in the target and 12, -24, 0 in the image.
  assert.deepEqual(edgeContrast(image, target), {
    slope: (24 * 12 - 96 * 24) / (24 ** 2 + 96 ** 2 + 72 ** 2),
    reversed: 1 / 3,
    mae: (12 + 120 + 72) / 3,
  })
})

test('uses Rec.709 luma and ignores large candidate changes below the reference threshold', () => {
  const target = png(3, [[0, 0, 255], 0, [0, 100, 0]])
  const image = png(3, [255, 0, [100, 0, 0]])
  const { slope, reversed, mae } = edgeContrast(image, target)
  assert.ok(Math.abs(slope - 0.2126 / 0.7152) < 1e-12)
  assert.equal(reversed, 0)
  assert.ok(Math.abs(mae - 50.26) < 1e-12)
})

test('rejects a reference with no qualifying edges', () => {
  assert.throws(() => edgeContrast(png(1, [0, 255]), png(1, [0, 23])), /No reference edges/)
})

test('rejects mismatched dimensions', () => {
  assert.throws(() => edgeContrast(png(1, [0, 48]), png(2, [0, 48])), assert.AssertionError)
})
