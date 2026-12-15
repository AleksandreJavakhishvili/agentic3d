import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { evaluate, traceExposureStudy } from '../../src/sdk.js'
import { pixelDifference, measureForeground } from '../../src/metrics.js'
import { meterMask } from '../../src/metering.js'
import { reviewPair } from '../../src/render-review.js'
import { PNG } from 'pngjs'
const dir = process.argv[2]
if (!dir) throw Error('Supply a separate review directory')
mkdirSync(dir, { recursive: true })
const metrics = []
for (const artist of ['full', 'subject']) {
  const read = (file: string) => readFileSync(new URL(artist + '/' + file, import.meta.url))
  const scene = JSON.parse(read('scene.json').toString())
  const frame = evaluate({ ...scene, exposure: 0 })
  const options = {
    width: 1024,
    height: 1024,
    samples: 64,
    backend: 'metal',
    sampler: 'progressive',
    denoise: true,
    toneMapping: 'filmic',
  } as const
  const { results, nativeTraces } = await traceExposureStudy(frame, options, [{}, { objects: 'auto' }])
  const { mask, excludedBackdrop } = meterMask(frame, 1024, 1024, { objects: 'auto' })
  const paired = results.map(({ exposure, png, imageMetrics }, i) => {
    const mode = i ? 'subject' : 'full'
    const image = PNG.sync.read(png)
    const subject = measureForeground(mask, image.data)
    writeFileSync(join(dir, artist + '-' + mode + '.png'), png)
    const reproduction =
      artist === mode ? pixelDifference(PNG.sync.read(read('result.png')), image, 0) : undefined
    return { mode, exposure, subject, imageMetrics, reproduction }
  })
  metrics.push({ artist, nativeTraces, excludedBackdrop, paired })
  const { html } = reviewPair(
    { label: 'Full model', png: results[0].png },
    { label: 'Automatic subject', png: results[1].png },
  )
  writeFileSync(join(dir, artist + '.html'), html)
}
writeFileSync(join(dir, 'metrics.json'), JSON.stringify(metrics, null, 2))
