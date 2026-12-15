import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { cases } from './cases.js'
import { evaluate, patch } from '../../src/scene.js'
import { optimizeLighting } from '../../src/lighting.js'
import { reviewPair } from '../../src/render-review.js'
import { silhouette, scoreLight } from '../../src/metering.js'
import { PNG } from 'pngjs'
import { local } from '../../src/workspace.js'
import { patchSchema } from '../../src/schema.js'

const backend = process.argv.includes('--cpu') ? 'cpu' : 'metal'
const results = []
for (const { title, path, exclude, width = 1024 } of cases) {
  const frame = evaluate(JSON.parse(readFileSync(path, 'utf8')))
  const objects = exclude
    ? Object.keys(frame.model.objects).filter((k) => !exclude.includes(k))
    : undefined
  const study = await optimizeLighting(frame.scene, 1, {
    strategy: 'studio',
    budget: 8,
    width: width / 4,
    height: 256,
    backend,
    samples: 32,
    denoise: true,
    sampler: 'progressive',
    toneMapping: 'filmic',
    objects,
    verify: { width, height: 1024, samples: 128, alternatives: 6 },
  })
  const check = study.verification!
  const mask = silhouette(frame, width, 1024, study.settings)
  for (const candidate of check.candidates) {
    const image = PNG.sync.read(readFileSync(candidate.png))
    assert.equal(image.width, width)
    assert.equal(image.height, 1024)
    const measured = scoreLight(mask, image.data, study.settings, true)
    assert.deepEqual(measured.metrics, candidate.metrics)
    assert.equal(measured.score, candidate.score)
  }
  const original = check.candidates
    .filter((c) => !study.candidates[c.previewIndex].changes.lights)
    .reduce((a, b) => (a.score >= b.score ? a : b))
  assert.equal(study.score, Math.max(...check.candidates.map((c) => c.score)))
  const finalScene = evaluate(patch(frame.scene, patchSchema.parse(study.changes))).scene
  const finalPNG = readFileSync(study.png)
  const proposed = check.candidates.find((c) => c.previewIndex === check.previewWinner)!
  const before = proposed.previewIndex === check.winner ? original : proposed
  const pair = reviewPair(
    {
      label: before === original ? 'Original rig with metering' : 'Preview choice at final quality',
      png: readFileSync(before.png),
    },
    { label: 'Verified studio winner', png: finalPNG },
  )
  writeFileSync(join(local, title + '.html'), pair.html)
  writeFileSync(join(local, title + '.json'), JSON.stringify(finalScene))
  writeFileSync(join(local, title + '.png'), finalPNG)
  results.push({
    title,
    backend,
    previewWinner: check.previewWinner,
    winner: check.winner,
    traces: study.nativeTraces,
    finalTraces: check.nativeTraces,
    compared: [before.previewIndex, check.winner],
    images: pair.hashes,
    verification: check.candidates.map(({ previewIndex, metrics, score }) => ({
      previewIndex,
      ...metrics,
      score,
    })),
    candidates: study.candidates.map(({ metrics, score, changes }) => ({
      ...metrics,
      score,
      exposure: changes.exposure ?? frame.scene.exposure,
    })),
  })
}
console.log(JSON.stringify(results, null, 2))
