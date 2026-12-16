import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { evaluate, fitExcursion, glb, smoothMotion, auditGlbSupport } from '../../../src/sdk.js'
import { checkRevision } from '../check-revision.mjs'
import { supportCheck, rotatingLoads } from '../loads.mjs'
const file = (s) => new URL(s, import.meta.url)
const load = (s) => JSON.parse(readFileSync(file(s)))
const scene = evaluate(load('../agentic3d/result.json')).scene
const { hz, ...checks } = supportCheck(rotatingLoads(scene.parts), 24)
const support = { ...checks, rates: [hz, 48, 120, 240] }
const sides = ['left', 'right']
const solve = sides.map((side) => ({
  parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((p) => side + p),
  bend: [0, -1, 0],
}))
const geometry = {
  planted: sides.flatMap((side) => ['Boot', 'Sole', 'Ankle'].map((p) => side + p)),
  loop: Object.keys(scene.parts),
  toleranceMm: 0.5,
}
const fit = await fitExcursion(scene, {
  object: 'body',
  controls: ['parts.body.position'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio: 0.65,
  fade: 0,
  solve,
  geometry,
  motion: { fps: 24 },
})
assert(fit.changes)
const revised = { ...scene, ...fit.changes }
const controls = revised.animation.tracks.map((t) => t.target).filter((t) => t !== 'parts.head.rotation')
const smooth = await smoothMotion(revised, {
  fps: 72,
  controls,
  geometry: { ...geometry, chains: solve.map((c) => c.parts) },
  support,
})
assert(smooth.changes)
const yaw = (scene) => scene.animation.tracks.find((t) => t.target === 'parts.head.rotation')
assert.deepEqual(yaw(smooth.changes), yaw(scene))
assert.deepEqual(yaw(load('result.json')), yaw(scene))
const output = await glb(evaluate({ ...revised, ...smooth.changes }), smooth.selected.options)
writeFileSync(file('engine.glb'), output)
assert.deepEqual(
  await glb(evaluate(load('result.json')), { shot: false, motion: { fps: 72 } }),
  readFileSync(file('result.glb')),
)
const results = {}
for (const name of ['result.glb', 'engine.glb']) {
  const playback = await checkRevision(file(name), 0.65, 72)
  const margins = {}
  for (const hz of support.rates) {
    const r = await auditGlbSupport(readFileSync(file(name)), { ...checks, hz })
    assert(r.passed)
    margins[hz] = Math.min(...r.timeline.map((t) => t.marginMm))
  }
  results[name] = { playback, margins }
  console.log(name, playback.linkGapMm, margins)
}
writeFileSync(file('scores.json'), JSON.stringify(results, null, 2) + '\n')
