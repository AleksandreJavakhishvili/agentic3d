// Compare resampling alone with interpolation through exactly the same poses.
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { evaluate, glb, optimizeMotion, smoothMotion } from '../../../src/sdk.js'
import { supportCheck, rotatingLoads } from '../loads.mjs'
import { checkRevision } from '../check-revision.mjs'
import { createHash } from 'node:crypto'
const file = (s) => new URL(s, import.meta.url)
const frame = evaluate(JSON.parse(readFileSync(file('agentic3d/result.json'))))
const { hz, ...checks } = supportCheck(rotatingLoads(frame.scene.parts), 24)
const support = { ...checks, rates: [hz, 48, 119, 120, 137, 223, 239, 240, 241, 299] }
const geometry = {
  chains: ['left', 'right'].map((side) =>
    ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((p) => side + p),
  ),
  planted: ['leftSole', 'rightSole'],
  loop: Object.keys(frame.scene.parts),
  toleranceMm: 0.5,
}
const baseline = await optimizeMotion(frame, { geometry, support, candidates: [24, 48, 72, 240] })
assert(!baseline.passed)
const attempts = []
for (const fps of [48, 72]) {
  const fit = await smoothMotion(frame.scene, { geometry, support, fps })
  attempts.push(...fit.results)
  if (fps === 48) {
    assert.equal(fit.changes, null)
    continue
  }
  assert(fit.selected && fit.changes)
  const tracks = fit.changes.animation.tracks
  for (const [i, t] of tracks.entries())
    assert.deepEqual(
      t.keys.filter((_, k) => k % 3 === 0),
      frame.scene.animation.tracks[i].keys,
    )
  const bytes = await glb(evaluate({ ...frame.scene, ...fit.changes }), fit.selected.options)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), fit.selected.sha256)
  writeFileSync(file('smooth.glb'), bytes)
  const playback = await checkRevision(file('smooth.glb'), 0.7, fps)
  console.log(playback)
  writeFileSync(
    file('smooth.json'),
    JSON.stringify({ baseline: baseline.results, attempts, playback }, null, 2) + '\n',
  )
}
