import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { fitExcursionGlb, auditGlbSupport, evaluate, glb } from '../../../src/sdk.ts'
import { runs, request } from '../requests.mjs'
import { checkRevision } from '../../sway/check-revision.mjs'
import { pairedPlayer } from '../../paired-player.mjs'

const file = (name) => fileURLToPath(new URL(name, import.meta.url))
const robot = runs.find((r) => r.kind === 'sway')
const input = request(robot)
const { rates, ...constraints } = {
  ...input.support,
  rates: [24, 48, 120, 235, 238, 239],
  minMargin: 24,
}
const settings = {
  ...input,
  motion: { fps: 192 },
  support: { ...constraints, rates },
  maxAttempts: 5,
  timeScales: [1.25, 1.125],
}
const fit = await fitExcursionGlb(robot.scene, settings)
assert.deepEqual(
  fit.trials.map((t) => t.reason),
  ['ratio', 'comparison', 'support', 'support', undefined],
)
assert(fit.bytes && fit.summary.timeScale === 1.25)
const result = { ...robot.scene, ...fit.changes }
assert.deepEqual(await glb(evaluate(JSON.parse(JSON.stringify(result))), fit.options), fit.bytes)
writeFileSync(file('result.glb'), fit.bytes)
writeFileSync(file('result.json'), JSON.stringify(result) + '\n')
const playback = await checkRevision(
  file('result.glb'),
  robot.ratio,
  settings.motion.fps,
  fit.summary.timeScale,
)
// Test a sparse-rate false pass separately. The demo never publishes its bytes.
const sparse = await fitExcursionGlb(robot.scene, {
  ...settings,
  motion: { fps: 96 },
  support: { ...constraints, minMargin: 18, rates: [24, 48, 120, 239] },
})
assert(sparse.passed)
const missed = await auditGlbSupport(sparse.bytes, {
  ...constraints,
  minMargin: 18,
  hz: 235,
  summaryOnly: true,
})
assert(!missed.passed)
const margin = (a) => a.timeline.find((t) => t.sample === a.lowestMarginSample).marginMm
const sweep = []
for (let hz = 24; hz <= 239; hz++) {
  const audit = await auditGlbSupport(fit.bytes, { ...constraints, hz, summaryOnly: true })
  assert(audit.passed && margin(audit) >= constraints.minMargin, 'support at ' + hz)
  sweep.push({ hz, marginMm: margin(audit) })
}
const additional = { count: sweep.length, worst: sweep.sort((a, b) => a.marginMm - b.marginMm)[0] }
const report = {
  minMarginMm: constraints.minMargin,
  initial: fit.trials[2].observations,
  intermediate: fit.trials[3].observations,
  sparse: {
    fps: 96,
    minMarginMm: 18,
    fit: sparse.summary.support,
    missed: { hz: 235, marginMm: margin(missed) },
  },
  accepted: fit.summary,
  playback,
  additional,
}
writeFileSync(file('scores.json'), JSON.stringify(report, null, 2) + '\n')
console.log(playback, additional)
if (!process.argv.includes('--no-movie')) {
  // Regenerate the pre-support motion for visual comparison only.
  const preview = await fitExcursionGlb(robot.scene, {
    ...input,
    motion: settings.motion,
    support: undefined,
  })
  assert(preview.bytes)
  const failed = await auditGlbSupport(preview.bytes, { ...constraints, hz: 238, summaryOnly: true })
  assert(
    !failed.passed && failed.failures === fit.trials[2].observations.find((r) => r.hz === 238).failures,
  )
  await pairedPlayer({
    labels: ['2.0 s · Below margin', '2.5 s · Within margin'],
    data: [preview.bytes, fit.bytes].map((b) => b.toString('base64')),
    seconds: 10,
    still: 30,
    preview: file('preview.png'),
    movie: file('playback.mp4'),
  })
}
