import assert from 'node:assert/strict'
import { cpus } from 'node:os'
import { writeFileSync } from 'node:fs'
import { fitExcursionGlb } from '../../src/sdk.ts'
import { feederEdit } from './requests.mjs'

const { scene, input } = feederEdit({ fromHz: 24, toHz: 239 })
const settings = { ...input, maxBakeFps: 192, maxAttempts: 8 }
const measurements = { exhaustive: [], screened: [] }
let baseline
// Warm up export and comparison before timing the complete searches.
await fitExcursionGlb(scene, { ...input, support: undefined })
for (const retryFailedRateFirst of [false, true, true, false, false, true, true, false]) {
  const start = performance.now()
  const result = await fitExcursionGlb(scene, { ...settings, retryFailedRateFirst })
  const elapsedMs = Math.round(performance.now() - start)
  assert(result.passed && result.summary.sweep.uniqueGrids === 216)
  baseline ??= result
  assert.deepEqual(result.summary, baseline.summary)
  assert.deepEqual(result.bytes, baseline.bytes)
  const work = { grids: 0, samples: 0, rejectedEarly: [] }
  for (const [i, trial] of result.trials.entries()) {
    assert.equal(trial.reason, baseline.trials[i].reason)
    if (trial.rejectedAt) {
      assert(!trial.sweep && !trial.rejectedAt.passed && trial.reason === 'support')
      work.rejectedEarly.push({ fps: trial.fps, hz: trial.rejectedAt.requestedHz })
      work.grids++
      work.samples += trial.rejectedAt.sampleCount
    } else if (trial.sweep) {
      assert.deepEqual(trial.sweep, baseline.trials[i].sweep)
      work.grids += trial.sweep.uniqueGrids
      work.samples += trial.sweep.checkedSamples
    }
  }
  const mode = retryFailedRateFirst ? 'screened' : 'exhaustive'
  measurements[mode].push({ elapsedMs, work })
  console.log(mode, elapsedMs, work)
}
const report = { cpu: cpus()[0].model, node: process.version, sha256: baseline.sha256 }
for (const [mode, rows] of Object.entries(measurements)) {
  for (const row of rows) assert.deepEqual(row.work, rows[0].work)
  const elapsedMs = rows.map((r) => r.elapsedMs)
  const [, a, b] = elapsedMs.toSorted((a, b) => a - b)
  report[mode] = { ...rows[0].work, elapsedMs, medianMs: (a + b) / 2 }
}
assert(report.screened.samples < report.exhaustive.samples)
writeFileSync(new URL('retry-cost.json', import.meta.url), JSON.stringify(report, null, 2) + '\n')
