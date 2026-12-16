// Run after the independent checks in check.mjs. Confirm that automatic retries
// reproduce those validated bytes without knowing the successful fade up front.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fitExcursionGlb } from '../../src/sdk.ts'
import { runs, request } from './requests.mjs'
const read = (path) => readFileSync(new URL(path, import.meta.url))
const scores = {}
for (const run of runs) {
  const { scene, kind } = run
  const fit = await fitExcursionGlb(scene, request(run))
  assert.deepEqual(
    fit.trials.map((t) => t.reason),
    ['ratio', 'comparison', undefined],
  )
  assert(fit.passed && fit.summary.fade === 0)
  assert.deepEqual(fit.bytes, read(kind + '/after/result.glb'))
  const rejected = fit.trials[1].comparison.results.find((row) => row.failures)
  scores[kind] = { sha256: fit.sha256, rejected, accepted: fit.summary }
}
console.log(JSON.stringify(scores, null, 2))
