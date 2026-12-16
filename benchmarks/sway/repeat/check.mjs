import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { auditGlbMotion, compareGlbMotion, evaluate, glb } from '../../../src/sdk.js'
import { checkRevision } from '../check-revision.mjs'

const file = (name) => new URL(name, import.meta.url)
const read = (name) => readFileSync(file(name))
const delivered = read('result.glb')
const output = evaluate(JSON.parse(read('result.json')))
const input = evaluate(JSON.parse(read('../agentic3d/result.json')))
const head = (frame) => frame.scene.animation.tracks.find((t) => t.target === 'parts.head.rotation')
assert.deepEqual(head(output), head(input))
assert.deepEqual(delivered, await glb(output, { shot: false, motion: { fps: 72 } }))
assert.deepEqual(delivered, read('../transfer/engine.glb'))
const score = await checkRevision(file('result.glb'), 0.65, 72)
assert.equal(score.sha256, JSON.parse(read('../transfer/scores.json'))['engine.glb'].playback.sha256)
console.log(score)

// Use the engine's exported-pose check on both knees, including subframes.
const knees = await auditGlbMotion(delivered, {
  bends: ['left', 'right'].map((side) => ({
    joints: ['Hip', 'Knee', 'Ankle'].map((name) => side + name),
    direction: [0, -1, 0],
  })),
  toleranceMm: 0.001,
})
assert(knees.passed && knees.sampleCount === score.sampleCount)

const report = await compareGlbMotion(read('../agentic3d/result.glb'), delivered, {
  checks: [
    { objects: Object.keys(input.scene.parts), end: 1 },
    { objects: ['body'], start: 1, gain: 0.65 },
    { objects: ['head'], mode: 'basis' },
  ],
})
assert(report.passed && report.sampleCount === 49)
console.log('Maximum original-key error (mm)', Math.max(...report.results.map((r) => r.maxErrorMm)))
