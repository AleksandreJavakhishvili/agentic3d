import { readFileSync, writeFileSync } from 'node:fs'
import { fitExcursionGlb, auditGlbSupport } from '../../../../src/sdk.ts'
import { rotatingLoads, supportCheck } from '../../../sway/loads.mjs'

const file = (name) => new URL(name, import.meta.url)
const source = (ext) => readFileSync(file('../../../sway/agentic3d/result.' + ext))
const scene = JSON.parse(source('json'))
const objects = Object.keys(scene.parts)
const sides = ['left', 'right']
const bend = [0, -1, 0]
const solve = sides.map((side) => ({
  parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((name) => side + name),
  bend,
}))
const reference = { start: 0, end: 1 }
const window = { start: 1, end: 2 }
const ratio = 0.72
const checks = [
  { objects, ...reference },
  { objects: ['body'], ...window, mode: 'center', gain: ratio },
  { objects: ['head'], mode: 'basis' },
]
const support = supportCheck(rotatingLoads(scene.parts), 24)
const fit = await fitExcursionGlb(scene, {
  object: 'body',
  controls: ['parts.body.position'],
  reference,
  window,
  ratio,
  fade: 0,
  smooth: true,
  motion: { fps: 72 },
  solve,
  maxAttempts: 2,
  referenceGlb: source('glb'),
  compare: { checks },
  geometry: {
    loop: objects,
    planted: sides.flatMap((s) => [s + 'Boot', s + 'Sole', s + 'Ankle']),
    bends: solve.map(({ parts: [hip, , knee, , ankle] }) => ({
      joints: [hip, knee, ankle],
      direction: bend,
    })),
    toleranceMm: 0.01,
    excursions: ['x', 'y'].flatMap((axis) =>
      [reference, window].map((span) => ({
        ...span,
        object: 'body',
        vertex: 'center',
        axis,
        minMm: 0,
        maxMm: 100,
      })),
    ),
  },
})
if (!fit.passed) throw Error(JSON.stringify(fit.trials))
const comparison = fit.trials.at(-1).comparison
const stability = []
for (const hz of [24, 48, 120, 240]) {
  const r = await auditGlbSupport(fit.bytes, { ...support, hz })
  const minMarginMm = r.timeline.find((t) => t.sample === r.lowestMarginSample)?.marginMm
  stability.push({ hz, samples: r.sampleCount, minMarginMm, failures: r.failures, passed: r.passed })
}

const { audit, bytes } = fit
function summarize(rows, samples) {
  if (!rows.length) throw Error('Missing check')
  return {
    samples,
    objects: rows.length,
    maxErrorMm: Math.max(...rows.map((r) => r.maxErrorMm)),
    failures: rows.reduce((n, r) => n + r.failures, 0),
  }
}
const checksByType = {}
for (const [name, mode] of Object.entries({
  firstPoses: 'pose',
  bodyXYZ: 'center',
  headOrientation: 'basis',
})) {
  const rows = comparison.results.filter((r) => r.mode === mode)
  const { start, end } = rows[0]
  // The supplied GLB has a uniform key grid including both endpoints.
  const samples =
    1 + Math.round(((comparison.sampleCount - 1) * (end - start)) / scene.animation.duration)
  checksByType[name] = summarize(rows, samples)
}
for (const kind of ['link', 'planted', 'loop', 'bend']) {
  const rows = audit.results.filter((r) => r.kind === kind)
  checksByType[kind] = summarize(rows, kind === 'loop' ? 2 : audit.sampleCount)
  if (kind === 'bend') checksByType.bend.minBendMm = Math.min(...rows.map((r) => r.minBendMm))
}
const travelMm = {}
for (const { excursion, excursionMm } of audit.results.filter((r) => r.kind === 'excursion')) {
  const span = excursion.start === 0 ? 'first' : 'second'
  travelMm[span] ??= {}
  travelMm[span][excursion.axis] = excursionMm
}
const passed =
  comparison.passed &&
  comparison.sha256 === audit.sha256 &&
  audit.passed &&
  stability.every((r) => r.passed && r.minMarginMm >= 2)
console.log(
  JSON.stringify(
    {
      passed,
      fps: fit.options.motion.fps,
      gain: fit.trials.at(-1).gain,
      travelMm,
      sourceKeys: comparison.sampleCount,
      checksByType,
      support: stability,
    },
    (_, v) => (typeof v === 'number' ? Number(v.toPrecision(8)) : v),
  ),
)
if (!passed) throw Error('Delivery failed verification')
writeFileSync(file('result.json'), JSON.stringify({ ...scene, ...fit.changes }, null, 2) + '\n')
writeFileSync(file('result.glb'), bytes)
