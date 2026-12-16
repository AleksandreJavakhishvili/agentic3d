// From studio, run AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/feeder/trial/generate.mjs
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { auditGlbMotion, compareGlbMotion, evaluate, fitExcursion, glb } from '../../../src/sdk.ts'

const file = (name) => new URL(name, import.meta.url)
const source = JSON.parse(await readFile(file('../source.json'), 'utf8'))
const original = await readFile(file('../original.glb'))
const all = Object.keys(source.parts)
const parts = ['pivot', 'beam', 'hinge', 'rod', 'slider']
const bend = [0, 0, 1]
const first = { start: 0, end: 1 }
const second = { start: 1, end: 2 }
const gain = 77 / 110
const geometry = {
  bends: [{ joints: ['pivot', 'hinge', 'slider'], direction: bend, minMm: 30 }],
  planted: all.filter((id) => !/^(carriage|bearing|pointer|slider|beam|rod|hinge)/.test(id)),
  loop: all,
  toleranceMm: 0.5,
  substeps: 8,
}
const fit = await fitExcursion(source, {
  object: 'carriage',
  axis: 'x',
  controls: ['parts.carriage.position'],
  reference: second,
  window: first,
  ratio: gain,
  fade: 0,
  tolerance: 1e-6,
  smooth: true,
  motion: { fps: 72 },
  solve: [{ parts, bend }],
  geometry,
})
assert(fit.passed && fit.changes, JSON.stringify(fit.trials))
const scene = { ...source, ...fit.changes }
const bytes = await glb(evaluate(scene), fit.options)

// Compare the actual delivery against the supplied binary at its own keys.
const comparison = await compareGlbMotion(original, bytes, {
  grid: 'reference',
  checks: [
    { objects: ['carriage', 'pointer'], ...first, mode: 'center', gain },
    { objects: all, ...second, mode: 'pose' },
  ],
})
assert(comparison.passed, JSON.stringify(comparison.results.filter((r) => r.failures)))
const orientation = await compareGlbMotion(original, bytes, {
  grid: 'both',
  checks: [{ objects: ['carriage'], mode: 'basis' }],
})
assert(orientation.passed)
const audit = await auditGlbMotion(bytes, {
  ...geometry,
  chains: [parts],
  excursions: [first, second].map((window, i) => ({
    ...window,
    object: 'carriage',
    axis: 'x',
    vertex: 'center',
    minMm: [77, 110][i] - 0.001,
    maxMm: [77, 110][i] + 0.001,
  })),
})
assert(audit.passed, JSON.stringify(audit.results.filter((r) => !r.passed)))
assert.equal(audit.sampleCount, 2 * 72 * geometry.substeps + 1)
console.log({
  originalKeys: comparison.sampleCount,
  firstErrorsMm: comparison.results.slice(0, 2).map((r) => r.maxErrorMm),
  secondParts: all.length,
  secondMaxMm: Math.max(...comparison.results.slice(2).map((r) => r.maxErrorMm)),
  orientationMm: orientation.results[0].maxErrorMm,
  samples: audit.sampleCount,
  fixedAndLoopMaxMm: Math.max(
    ...audit.results.filter((r) => ['planted', 'loop'].includes(r.kind)).map((r) => r.maxErrorMm),
  ),
  motion: audit.results.filter((r) => ['link', 'bend', 'excursion'].includes(r.kind)),
})
await writeFile(file('result.json'), JSON.stringify(scene) + '\n')
await writeFile(file('result.glb'), bytes)
