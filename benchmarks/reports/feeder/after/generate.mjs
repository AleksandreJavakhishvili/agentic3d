// From studio: AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/reports/feeder/after/generate.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { fitExcursionGlb } from '../../../../src/sdk.ts'

const file = (name) => new URL(name, import.meta.url)
const input = (name) => readFileSync(file('../../../feeder/' + name))
const scene = JSON.parse(input('source.json'))
const all = Object.keys(scene.parts)
const fixed = ['bed', 'stand', 'pivot']
const up = [0, 0, 1]
const reference = { start: 0, end: 1 }
const window = { start: 1, end: 2 }
const ratio = 88 / 110
const fps = 72

const fit = await fitExcursionGlb(scene, {
  referenceGlb: input('original.glb'),
  object: 'carriage',
  axis: 'x',
  controls: ['parts.carriage.position'],
  reference,
  window,
  ratio,
  tolerance: 0.00001,
  fade: 0,
  motion: { fps },
  smooth: true,
  solve: [{ parts: ['pivot', 'beam', 'hinge', 'rod', 'slider'], bend: up }],
  geometry: {
    planted: fixed,
    loop: all,
    substeps: 10,
    toleranceMm: 0.5,
    bends: [{ joints: ['pivot', 'hinge', 'slider'], direction: up, minMm: 30 }],
    excursions: [
      { object: 'pointer', vertex: 'center', axis: 'x', ...window, minMm: 87.999, maxMm: 88.001 },
    ],
  },
  compare: {
    grid: 'reference',
    checks: [
      { objects: all, ...reference },
      { objects: fixed, ...window },
      { objects: ['carriage', 'pointer'], mode: 'center', gain: ratio, ...window },
      { objects: ['carriage'], mode: 'basis' },
    ],
  },
})

console.log(JSON.stringify({ fps, ...fit.summary, support: fit.summary.support ?? [] }))
if (
  !fit.passed ||
  !fit.summary.comparison?.passed ||
  Math.abs(fit.summary.travelMm - 88) > 0.001 ||
  fit.summary.geometry.checks.bend.minBendMm < 30
)
  throw Error('Delivery rejected')
writeFileSync(file('result.json'), JSON.stringify({ ...scene, ...fit.changes }) + '\n')
writeFileSync(file('result.glb'), fit.bytes)
