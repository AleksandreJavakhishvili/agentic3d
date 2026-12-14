import { readFileSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { evaluate } from '../../src/scene.js'
import { traceImage } from '../../src/tracer.js'
import { reviewPair } from '../../src/render-review.js'
import { pixelDifference } from '../../src/metrics.js'
import { sha256 } from '../../src/digest.js'

const base = new URL('../pip/round6/agentic3d/', import.meta.url)
const frame = evaluate(JSON.parse(readFileSync(new URL('scene.json', base), 'utf8')))
const settings = { width: 1024, height: 1024, backend: 'metal', toneMapping: 'filmic' } as const
const original = readFileSync(new URL('result.png', base))
const { png } = await traceImage(frame, {
  ...settings,
  samples: 64,
  denoise: true,
  sampler: 'progressive',
})
const { png: reference } = await traceImage(frame, {
  ...settings,
  samples: 1024,
  sampleSeed: 65535,
  denoise: false,
  sampler: 'random',
})
const target = PNG.sync.read(reference)
const mse = (image: Buffer) => pixelDifference(PNG.sync.read(image), target).mse
const pair = reviewPair({ label: 'Round six', png: original }, { label: 'Current filter', png })
writeFileSync(new URL('../../../Pip denoise.html', import.meta.url), pair.html)
writeFileSync(new URL('../../../Pip denoise.png', import.meta.url), png)
console.log(
  JSON.stringify(
    {
      settings,
      reference: sha256(reference),
      images: pair.hashes,
      originalMse: mse(original),
      currentMse: mse(png),
    },
    null,
    2,
  ),
)
