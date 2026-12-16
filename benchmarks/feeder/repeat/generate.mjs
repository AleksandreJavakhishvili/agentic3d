// From studio: AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/feeder/repeat/generate.mjs
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { fitExcursionGlb } from '../../../src/sdk.ts'

const file = (name) => new URL(name, import.meta.url)
const source = JSON.parse(await readFile(file('../source.json'), 'utf8'))
const referenceGlb = await readFile(file('../original.glb'))
const all = Object.keys(source.parts)
const fixed = all.filter((id) => !/^(carriage|bearing|pointer|beam|rod|hinge|slider)/.test(id))
const first = { start: 0, end: 1 }
const second = { start: 1, end: 2 }
const ratio = 77 / 110
const up = [0, 0, 1]
const fit = await fitExcursionGlb(source, {
  object: 'carriage',
  axis: 'x',
  controls: ['parts.carriage.position'],
  reference: second,
  window: first,
  ratio,
  fade: 0,
  tolerance: 0.000001,
  motion: { fps: 72 },
  smooth: true,
  solve: [{ parts: ['pivot', 'beam', 'hinge', 'rod', 'slider'], bend: up }],
  geometry: {
    bends: [{ joints: ['pivot', 'hinge', 'slider'], direction: up, minMm: 30 }],
    planted: fixed,
    loop: all,
    toleranceMm: 0.5,
    substeps: 8,
  },
  referenceGlb,
  compare: {
    grid: 'reference',
    checks: [
      { objects: ['carriage', 'pointer'], ...first, mode: 'center', gain: ratio },
      { objects: all, ...second, mode: 'pose' },
      { objects: ['carriage'], mode: 'basis' },
    ],
  },
})
if (!fit.passed)
  throw Error(
    JSON.stringify(
      fit.trials.map(({ comparison, ...t }) => ({
        ...t,
        failed: comparison?.results.filter((r) => r.failures).slice(0, 3),
      })),
    ),
  )
const trial = fit.trials.at(-1)
const comparison = trial.comparison
assert(comparison.passed && comparison.sampleCount === 49)
assert(Math.abs(trial.travelMm - 77) < 0.001)
assert(fit.audit.passed && fit.audit.sampleCount === 144 * 8 + 1)
const result = { ...source, ...fit.changes }
await writeFile(file('result.json'), JSON.stringify(result) + '\n')
await writeFile(file('result.glb'), fit.bytes)
const worst = (rows) => Math.max(...rows.map((r) => r.maxErrorMm))
const geometryError = (kind) => worst(fit.audit.results.filter((r) => r.kind === kind))
console.log({
  strokeMm: [trial.travelMm, trial.referenceMm],
  sourceKeys: comparison.sampleCount,
  firstDisplacementErrorMm: worst(comparison.results.filter((r) => r.mode === 'center')),
  secondPoseErrorMm: worst(comparison.results.filter((r) => r.mode === 'pose')),
  carriageBasisErrorMm: worst(comparison.results.filter((r) => r.mode === 'basis')),
  geometrySamples: fit.audit.sampleCount,
  jointErrorMm: geometryError('link'),
  minimumHingeHeightMm: fit.audit.results.find((r) => r.kind === 'bend').minBendMm,
  fixedErrorMm: geometryError('planted'),
  loopErrorMm: geometryError('loop'),
})
