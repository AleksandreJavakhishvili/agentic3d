// Recreate the revision from sparse body and head tracks. The engine
// replaces the ten dense tracks of the prior artist's leg solution.
import { readFileSync, writeFileSync } from 'node:fs'
import { animateChains, evaluate, glb } from '../../src/sdk.js'
import { score, revisionTargets as body } from './score.mjs'
const scene = JSON.parse(readFileSync(new URL('agentic3d/result.json', import.meta.url)))
const sides = ['left', 'right']
const fit = await animateChains(scene, {
  tracks: [
    {
      target: 'parts.body.position',
      interpolation: 'smootherstep',
      keys: body.map((value, i) => ({ time: i / 2, value })),
    },
  ],
  chains: sides.map((side) => ({
    parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((n) => side + n),
    bend: [0, -1, 0],
  })),
  planted: sides.flatMap((side) => ['Sole', 'Boot', 'Ankle'].map((n) => side + n)),
  loop: Object.keys(scene.parts),
})
if (!fit.audit.passed) throw Error(JSON.stringify(fit.audit.results.filter((r) => r.failures)))
const bytes = await glb(evaluate({ ...scene, ...fit.changes }), {
  shot: false,
  motion: { fps: fit.fps },
})
const out = process.argv[2]
if (!out) throw Error('Pass an output GLB path')
writeFileSync(out, bytes)
const result = await score(out, body)
if (
  result.sha256 !== fit.audit.sha256 ||
  result.bodyTargetMm > 0.5 ||
  result.failedContactSamples ||
  result.plantDriftMm > 1e-5 ||
  result.loopVertexMm > 1e-5
)
  throw Error('Independent playback failed')
console.log(result)
