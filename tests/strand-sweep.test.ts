import test from 'node:test'
import assert from 'node:assert/strict'
import { firstEntry, planeSpanClear } from '../src/physics/strand-sweep.js'

test('blended plane bound handles unequal gaps, a tangent and a narrow penetration', () => {
  // (1-u) + 4u - 9u(1-u) = (1-3u)^2.
  assert.equal(planeSpanClear(1, 4, 9), true)
  assert.equal(planeSpanClear(1, 4, 9.000001), false)
  assert.equal(planeSpanClear(-0.001, 4, -1), false)
  assert.equal(planeSpanClear(0, 4, 4), true)
  assert.equal(planeSpanClear(0, 4, 4.001), false)
})

test('a confirmed crossing resolves an earlier uncertain interval only within the time budget', () => {
  for (const offset of [2 ** -26, 2 ** -17]) {
    const crossing = 0.5 + offset
    const sample = (t: number) => ({ gap: crossing - t, t })
    // Force one inconclusive interval just to the left of the midpoint.
    const hit = firstEntry(sample, 1, sample(0), sample(1), (_, b) => b.t !== 0.5, 42)!
    assert.ok(hit.lower < 0.5)
    assert.ok(hit.fraction! > crossing)
    assert.equal(hit.limited, offset > 2 ** -24)
    assert.equal(hit.limited, hit.fraction! - hit.lower > 2 ** -24)
  }
})

test('exhausted search preserves uncertainty with and without a later witness', () => {
  for (const end of [-1, 1]) {
    let samples = 0
    const hit = firstEntry(
      () => {
        samples++
        return 1
      },
      4,
      1,
      end,
      () => false,
      42,
    )!
    assert.equal(samples, 256)
    assert.equal(hit.lower, 0)
    assert.equal(hit.limited, true)
    assert.equal(hit.fraction, end < 0 ? 1 : undefined)
  }
})
