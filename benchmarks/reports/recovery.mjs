// Run after the independent checks in check.mjs. Confirm that automatic retries
// reproduce those validated bytes without knowing the successful fade up front.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fitExcursionGlb } from '../../src/sdk.ts'
import { rotatingLoads, supportCheck } from '../sway/loads.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url))
const robot = JSON.parse(read('../sway/agentic3d/result.json'))
const { hz, ...support } = supportCheck(rotatingLoads(robot.parts), 24)
const runs = [
  {
    kind: 'sway',
    scene: robot,
    original: '../sway/agentic3d/result.glb',
    object: 'body',
    axis: 'z',
    ratio: 0.72,
    planted: ['leftSole', 'rightSole', 'leftBoot', 'rightBoot', 'leftAnkle', 'rightAnkle'],
    solve: ['left', 'right'].map((side) => ({
      parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((p) => side + p),
      bend: [0, -1, 0],
    })),
    orientation: 'head',
    support: { ...support, rates: [hz, 48, 120, 240] },
  },
  {
    kind: 'feeder',
    scene: JSON.parse(read('../feeder/source.json')),
    original: '../feeder/original.glb',
    object: 'carriage',
    axis: 'x',
    ratio: 0.8,
    planted: ['bed', 'stand', 'pivot'],
    solve: [{ parts: ['pivot', 'beam', 'hinge', 'rod', 'slider'], bend: [0, 0, 1] }],
    orientation: 'carriage',
    minMm: 30,
  },
]
const scores = {}
for (const {
  kind,
  scene,
  original,
  object,
  axis,
  ratio,
  planted,
  solve,
  orientation,
  support,
  minMm = 0,
} of runs) {
  const all = Object.keys(scene.parts)
  const fit = await fitExcursionGlb(scene, {
    object,
    axis,
    controls: [`parts.${object}.position`],
    reference: { start: 0, end: 1 },
    window: { start: 1, end: 2 },
    ratio,
    smooth: true,
    motion: { fps: 72 },
    solve,
    support,
    maxAttempts: 3,
    retryWithoutFade: true,
    geometry: {
      loop: all,
      planted,
      substeps: 10,
      toleranceMm: 0.5,
      bends: solve.map(({ parts, bend }) => ({
        joints: [parts[0], parts[2], parts[4]],
        direction: bend,
        minMm,
      })),
    },
    referenceGlb: read(original),
    compare: {
      checks: [
        { objects: all, end: 1 },
        {
          objects: kind === 'feeder' ? [object, 'pointer'] : [object],
          start: 1,
          mode: 'center',
          gain: ratio,
        },
        { objects: [orientation], mode: 'basis' },
      ],
    },
  })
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
