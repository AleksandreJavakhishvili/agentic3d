import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { fitExcursionGlb, auditGlbSupport } from '../../../../src/sdk.ts'

const file = (name) => new URL(name, import.meta.url)
const scene = JSON.parse(readFileSync(file('../../../feeder/source.json')))
const referenceGlb = readFileSync(file('../../../feeder/original.glb'))
const all = Object.keys(scene.parts)
const fixed = ['bed', 'stand', 'pivot']
const up = [0, 0, 1]
const fps = 72
const ratio = 88 / 110
const fit = await fitExcursionGlb(scene, {
  referenceGlb,
  object: 'carriage',
  axis: 'x',
  controls: ['parts.carriage.position'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio,
  tolerance: 0.00001,
  fade: 0,
  smooth: true,
  motion: { fps },
  solve: [{ parts: ['pivot', 'beam', 'hinge', 'rod', 'slider'], bend: up }],
  geometry: {
    planted: fixed,
    loop: all,
    toleranceMm: 0.5,
    substeps: 10,
    bends: [{ joints: ['pivot', 'hinge', 'slider'], direction: up, minMm: 30 }],
    excursions: [110, 88].map((mm, start) => ({
      object: 'pointer',
      axis: 'x',
      vertex: 'center',
      start,
      end: start + 1,
      minMm: mm,
      maxMm: mm,
    })),
  },
  compare: {
    grid: 'reference',
    checks: [
      { objects: all, end: 1 },
      { objects: ['carriage', 'pointer'], start: 1, mode: 'center', gain: ratio },
      { objects: ['carriage'], mode: 'basis' },
      { objects: fixed },
    ],
  },
})
if (!fit.passed)
  throw Error(
    JSON.stringify(
      fit.trials.map(({ comparison, ...t }) => ({
        ...t,
        failed: comparison?.results.filter((r) => r.failures).slice(0, 2),
      })),
    ),
  )
const { audit, bytes } = fit
const comparison = fit.trials.at(-1).comparison
assert(comparison.passed && audit.passed && comparison.sha256 === audit.sha256)
const rows = (kind) => audit.results.filter((r) => r.kind === kind)
const travel = rows('excursion').map((r) => r.excursionMm)
travel.forEach((mm, i) => assert(Math.abs(mm - [110, 88][i % 2]) < 0.001))
const bend = rows('bend')[0].minBendMm
assert(bend >= 30)
const support = await auditGlbSupport(bytes, {
  objects: ['frontLeft', 'frontRight', 'backLeft', 'backRight'],
  planeZ: 0,
  loads: [{ object: 'carriage', kg: 1 }],
  inertial: { gravityMmS2: [0, 0, -9810] },
  hz: fps,
  summaryOnly: true,
})
const maxError = (list) => Math.max(...list.map((r) => r.maxErrorMm))
const errors = (list, key) =>
  Object.fromEntries(
    [...new Set(list.map(key))].map((k) => [k, maxError(list.filter((r) => key(r) === k))]),
  )
const evidence = {
  passed: support.passed,
  fps,
  duration: audit.duration,
  travelMm: { carriage: travel.slice(0, 2), pointer: travel.slice(2) },
  sourceKeys: comparison.sampleCount,
  firstSecondParts: all.length,
  comparisonMaxErrorMm: errors(comparison.results, (r) =>
    r.mode === 'center'
      ? r.object + 'Displacement'
      : r.mode === 'basis'
        ? 'carriageOrientation'
        : r.end === 1
          ? 'firstSecondPose'
          : 'fixedPose',
  ),
  playbackSamples: audit.sampleCount,
  playbackMaxErrorMm: errors(audit.results, (r) => r.kind),
  minBendMm: bend,
  support: {
    carriageKg: 1,
    samples: support.sampleCount,
    failures: support.failures,
    minMarginMm: support.timeline.find((r) => r.sample === support.lowestMarginSample)?.marginMm,
  },
}
console.log(JSON.stringify(evidence, (_, v) => (typeof v === 'number' ? +v.toPrecision(7) : v)))
assert(support.passed)
writeFileSync(file('result.json'), JSON.stringify({ ...scene, ...fit.changes }) + '\n')
writeFileSync(file('result.glb'), bytes)
