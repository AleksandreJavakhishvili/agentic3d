import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { auditGlbSupportRates, fitExcursionGlb } from '../../src/sdk.ts'
import { feederEdit, request, runs } from './requests.mjs'

const file = (name) => new URL(name, import.meta.url)
const rates = { fromHz: 24, toHz: 239 }
const robot = runs.find((r) => r.kind === 'sway')
const settings = {
  ...request(robot),
  motion: { fps: 96 },
  timeScales: [1.125, 1.25],
  maxAttempts: 5,
  support: { ...robot.support, minMargin: 18, rates: [24, 48, 120, 239] },
}
const sparse = await fitExcursionGlb(robot.scene, settings)
assert(sparse.passed)
const robust = { ...settings.support, rates }
const audit = await auditGlbSupportRates(sparse.bytes, { ...robust, summaryOnly: false })
const missed = audit.observations.find((r) => r.requestedHz === 235)
assert(!missed.passed && missed.reasons.includes('margin'))
const blocked = await fitExcursionGlb(robot.scene, { ...settings, support: robust })
assert(!blocked.passed && !blocked.bytes && !blocked.changes)
assert.deepEqual(blocked.trials.at(-1).sweep, audit.summary)
const timing = {
  ...settings,
  motion: { fps: 192 },
  support: { ...robust, minMargin: 24 },
}
const timed = await fitExcursionGlb(robot.scene, timing)
assert(timed.passed && timed.summary.timeScale === 1.25)
assert.deepEqual(timed.bytes, readFileSync(file('timing/result.glb')))
const retried = await fitExcursionGlb(robot.scene, { ...timing, retryFailedRateFirst: true })
assert.deepEqual(retried.bytes, timed.bytes)
assert.deepEqual(retried.summary, timed.summary)
const { scene, input } = feederEdit(rates)
const coarse = await fitExcursionGlb(scene, input)
assert(!coarse.passed && !coarse.bytes && coarse.summary.reason === 'support')
const fine = await fitExcursionGlb(scene, { ...input, motion: { fps: 192 } })
assert(fine.passed && fine.summary.sweep.failedGrids === 0)
const automatic = await fitExcursionGlb(scene, { ...input, maxBakeFps: 192, maxAttempts: 8 })
assert(automatic.passed)
assert.equal(automatic.summary.timeScale, undefined)
assert.equal(automatic.changes.animation.duration, scene.animation.duration)
assert.equal(automatic.summary.sweep.failedGrids, 0)
assert.equal(automatic.summary.fps, 192)
assert.deepEqual(automatic.bytes, fine.bytes)
const scores = {
  robot: {
    sparse96: sparse.summary.support,
    missed,
    rejected96: audit.summary,
    accepted192: timed.summary.sweep,
    sha256: timed.sha256,
  },
  feeder: {
    automatic: {
      trials: automatic.trials.map(({ fps, reason, sweep }) => ({
        fps,
        reason,
        failedGrids: sweep?.failedGrids,
      })),
      fps: automatic.summary.fps,
      bytes: automatic.bytes.length,
      sha256: automatic.sha256,
      fixed192Bytes: fine.bytes.length,
    },
    rejected72: coarse.summary.sweep,
    accepted192: fine.summary.sweep,
    sha256: fine.sha256,
  },
}
writeFileSync(file('sweeps.json'), JSON.stringify(scores, null, 2) + '\n')
console.log(JSON.stringify(scores, null, 2))
