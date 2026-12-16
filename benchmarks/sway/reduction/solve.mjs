import { supportCheck, rotatingLoads } from '../loads.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { evaluate, fitExcursion, glb } from '../../../src/sdk.js'
import assert from 'node:assert/strict'
const file = (s) => new URL(s, import.meta.url)
const scene = evaluate(JSON.parse(readFileSync(file('../agentic3d/result.json')))).scene
const sides = ['left', 'right']
const request = {
  object: 'body',
  controls: ['parts.body.position'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  fade: 0,
  ratio: 0.7,
  tolerance: 0.0001,
  motion: { fps: 24 },
  solve: sides.map((side) => ({
    parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((p) => side + p),
    bend: [0, -1, 0],
  })),
  geometry: {
    planted: sides.flatMap((side) => ['Sole', 'Boot', 'Ankle'].map((p) => side + p)),
    loop: Object.keys(scene.parts),
    toleranceMm: 0.5,
  },
}
const fit = await fitExcursion(scene, request)
console.log(fit.trials)
assert(fit.passed && fit.changes)
writeFileSync(file('integrated.glb'), await glb(evaluate({ ...scene, ...fit.changes }), fit.options))

// Evaluate the same candidate under an additional, independent physical requirement.
const { hz, ...checks } = supportCheck(rotatingLoads(scene.parts), 24)
const guarded = await fitExcursion(scene, {
  ...request,
  maxAttempts: 2,
  support: { ...checks, rates: [hz, 48, 120, 240] },
})
const trial = guarded.trials.at(-1)
assert.equal(trial.reason, 'support')
assert.equal(guarded.changes, null)
assert.deepEqual(
  trial.observations.map((o) => o.passed),
  [true, true, false, false],
)
writeFileSync(file('support.json'), JSON.stringify(trial, null, 2) + '\n')
