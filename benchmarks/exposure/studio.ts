import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { cases } from './cases.js'
import { evaluate, patch } from '../../src/scene.js'
import { optimizeLighting } from '../../src/lighting.js'
import { reviewPair } from '../../src/render-review.js'
import { traceImage } from '../../src/tracer.js'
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
  })
  const control = study.candidates
    .filter((c) => !c.changes.lights)
    .reduce((a, b) => (a.score >= b.score ? a : b))
  assert.ok(study.score >= control.score)
  const settings = { ...study.settings, width, height: 1024, samples: 128 }
  async function verify(candidate: typeof control) {
    const model = evaluate(patch(frame.scene, patchSchema.parse(candidate.changes)))
    const { png } = await traceImage(model, settings)
    const mask = silhouette(model, width, 1024, settings)
    return { scene: model.scene, png, ...scoreLight(mask, PNG.sync.read(png).data, settings, true) }
  }
  const original = await verify(control)
  const final = study.png === control.png ? original : await verify(study)
  const pair = reviewPair(
    { label: 'Original rig with metering', png: original.png },
    { label: 'Studio search winner', png: final.png },
  )
  writeFileSync(join(local, title + '.html'), pair.html)
  writeFileSync(join(local, title + '.json'), JSON.stringify(final.scene))
  writeFileSync(join(local, title + '.png'), final.png)
  const winner = study.candidates.findIndex((c) => c.png === study.png)
  results.push({
    title,
    backend,
    winner,
    traces: study.nativeTraces,
    images: pair.hashes,
    verification: [original, final].map(({ metrics, score }) => ({ ...metrics, score })),
    candidates: study.candidates.map(({ metrics, score, changes }) => ({
      ...metrics,
      score,
      exposure: changes.exposure ?? frame.scene.exposure,
    })),
  })
}
console.log(JSON.stringify(results, null, 2))
