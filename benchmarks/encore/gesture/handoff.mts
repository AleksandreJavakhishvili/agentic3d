// Reproduce the original handoff with saved settings, then revise from JSON alone.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluate, fitExcursion, glb } from '../../../src/sdk.js'
const read = (name: string) => readFileSync(new URL(name, import.meta.url))
const source = evaluate({
  ...JSON.parse(read('../repeat/agentic3d/scene.json').toString()),
  interchange: { clipName: 'Allegretto', namedMeshes: ['shoe_L', 'shoe_R', 'baton'], metalFactor: 0.64 },
})
const motion = { fps: 60, duration: 2 }
assert.deepEqual(await glb(source, { motion, shot: false }), read('../repeat/agentic3d/result.glb'))
const reopened = evaluate(JSON.parse(JSON.stringify(source.scene)))
const fit = await fitExcursion(reopened.scene, {
  object: 'tip',
  controls: ['parts.armR.rotation', 'parts.elbowR.rotation', 'parts.handR.rotation'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio: 0.54,
  tolerance: 0.0003,
  fade: 0.2,
  motion,
})
assert(fit.passed && fit.changes)
const revised = evaluate({ ...reopened.scene, ...fit.changes })
assert.deepEqual(await glb(revised, fit.options), read('matched.glb'))
console.log('Source and revised exports match byte for byte', fit.sha256)
