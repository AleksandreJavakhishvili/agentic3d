import assert from 'node:assert/strict'
import { edgeThreshold, luminance } from './guided-helpers.mjs'

export function edgeContrast(image, target) {
  const { width, height } = target
  assert.equal(image.width, width)
  assert.equal(image.height, height)

  const reference = luminance(target)
  const candidate = luminance(image)
  let count = 0
  let product = 0
  let squared = 0
  let reversals = 0
  let absoluteError = 0

  function compare(i, j) {
    const ref = reference[i] - reference[j]
    if (Math.abs(ref) < edgeThreshold) return
    const delta = candidate[i] - candidate[j]
    count++
    product += ref * delta
    squared += ref * ref
    if (ref * delta < 0) reversals++
    absoluteError += Math.abs(delta - ref)
  }

  for (let i = 0; i < reference.length; i++) {
    if (i % width) compare(i, i - 1)
    if (i >= width) compare(i, i - width)
  }
  assert.ok(count, 'No reference edges found')
  return { slope: product / squared, reversed: reversals / count, mae: absoluteError / count }
}
