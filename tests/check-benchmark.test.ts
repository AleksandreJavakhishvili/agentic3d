import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkBenchmark } from '../tools/check-benchmark.js'

const row = {
  fixture: 'lamp',
  backend: 'cpu',
  device: 'CPU',
  sampler: 'progressive',
  fixtureSha256: 'a'.repeat(64),
  referenceSha256: 'b'.repeat(64),
  mse: 1,
  medians: { endToEndMs: 100 },
}
const base = {
  host: { cpu: 'A' },
  config: { samples: 4 },
  results: [row, { ...row, fixture: 'ring', mse: 0 }],
}
test('faster scenes cannot hide quality regressions or a slowdown elsewhere', () => {
  const next = structuredClone(base)
  next.results[0].medians.endToEndMs = 130
  next.results[0].mse = 0.3
  next.results[1].medians = { endToEndMs: 20 }
  next.results[1].mse = 0.001
  const check = checkBenchmark(base, next)
  assert.equal(check.passed, false)
  assert.deepEqual(
    check.comparisons.map((c) => c.regressions),
    [['endToEndMs'], ['mse']],
  )
  assert.ok(checkBenchmark(base, { ...base, results: base.results.toReversed() }).passed)
})
test('baseline checks reject incompatible inputs, missing cases and duplicate cases', () => {
  for (const delta of [
    { config: { samples: 8 } },
    { host: { cpu: 'B' } },
    { results: [row] },
    { results: [row, row] },
    ...[
      { referenceSha256: 'c'.repeat(64) },
      { fixtureSha256: 'c'.repeat(64) },
      { device: 'GPU' },
      { mse: NaN },
    ].map((change) => ({ results: [{ ...row, ...change }, base.results[1]] })),
  ])
    assert.throws(() => checkBenchmark(base, { ...base, ...delta }))
})
