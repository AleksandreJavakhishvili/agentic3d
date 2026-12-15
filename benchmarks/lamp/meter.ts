// Run after generating the two Agentic3D scene files. No gallery writes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { evaluate, traceMetered } from '../../src/sdk.js'
import { reviewPair } from '../../src/render-review.js'
import { measureForeground, measurePixels } from '../../src/metrics.js'
import { meterMask } from '../../src/metering.js'
const dir = process.argv[2]
if (!dir) throw Error('Pass a new output folder')
mkdirSync(dir, { recursive: true })
const rows = []
for (const variant of ['agentic3d', 'agentic3d-edit']) {
  const read = (file: string) => readFileSync(new URL('./' + variant + '/' + file, import.meta.url))
  const frame = evaluate(JSON.parse(read('scene.json').toString()))
  const before = read('result.png')
  const settings = { objects: 'auto' } as const
  const { mask } = meterMask(frame, 1024, 1024, settings)
  const result = await traceMetered(
    frame,
    {
      width: 1024,
      height: 1024,
      backend: 'metal',
      toneMapping: 'filmic',
      samples: 192,
      denoise: true,
      sampler: 'progressive',
    },
    settings,
  )
  const original = PNG.sync.read(before)
  const row = {
    variant,
    excluded: result.excludedBackdrop,
    initial: frame.scene.exposure,
    final: result.exposure,
    originalSubject: measureForeground(mask, original.data),
    rerenderedSubject: result.baseline,
    finalSubject: result.metrics,
    originalImage: measurePixels(original),
    finalImage: measurePixels(PNG.sync.read(result.png)),
  }
  rows.push(row)
  const { html } = reviewPair(
    { label: 'Full model', png: before },
    { label: 'Automatic subject', png: result.png },
  )
  writeFileSync(join(dir, variant + '.html'), html)
  writeFileSync(join(dir, variant + '.png'), result.png)
}
writeFileSync(join(dir, 'metrics.json'), JSON.stringify(rows, null, 2))
console.log(rows)
