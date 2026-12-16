import { readFile, writeFile } from 'node:fs/promises'
import { fitExcursionGlb } from '../../../../src/sdk.ts'
import { rotatingLoads, supportCheck } from '../../../sway/loads.mjs'

const file = (name) => new URL(name, import.meta.url)
const source = (ext) => readFile(file('../../../sway/agentic3d/result.' + ext))
const scene = JSON.parse(await source('json'))
const objects = Object.keys(scene.parts)
const sides = ['left', 'right']
const feet = sides.flatMap((s) => ['Boot', 'Sole', 'Ankle'].map((p) => s + p))
const bend = [0, -1, 0]
const solve = sides.map((s) => ({
  parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((p) => s + p),
  bend,
}))
const { hz, ...support } = supportCheck(rotatingLoads(scene.parts), 24)
const ratio = 0.72
const fit = await fitExcursionGlb(scene, {
  referenceGlb: await source('glb'),
  object: 'body',
  controls: ['parts.body.position'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio,
  fade: 0,
  smooth: true,
  motion: { fps: 72 },
  solve,
  maxAttempts: 2,
  geometry: {
    excursions: ['x', 'y'].flatMap((axis) =>
      [0, 1].map((start) => ({
        object: 'body',
        vertex: 'center',
        axis,
        start,
        end: start + 1,
        minMm: 0,
        maxMm: Number.MAX_VALUE,
      })),
    ),
    bends: solve.map(({ parts }) => ({ joints: [parts[0], parts[2], parts[4]], direction: bend })),
    planted: feet,
    loop: objects,
    toleranceMm: 0.5,
    substeps: 10,
  },
  compare: {
    checks: [
      { objects, end: 1 },
      { objects: ['body'], start: 1, mode: 'center', gain: ratio },
      { objects: ['head'], mode: 'basis' },
      { objects: feet, start: 1 },
    ],
  },
  support: { ...support, rates: [hz, 48, 120, 240] },
})
// The fitter places its two Z excursions before the extra X and Y checks.
const travel = fit.audit?.results.filter((r) => r.kind === 'excursion').map((r) => r.excursionMm)
const travelMmXYZ = travel && {
  first: [travel[2], travel[4], travel[0]],
  second: [travel[3], travel[5], travel[1]],
}
console.log(JSON.stringify({ ...fit.summary, travelMmXYZ }))
if (!fit.passed) throw Error('Delivery failed verification')
await writeFile(file('result.json'), JSON.stringify({ ...scene, ...fit.changes }, null, 2) + '\n')
await writeFile(file('result.glb'), fit.bytes)
