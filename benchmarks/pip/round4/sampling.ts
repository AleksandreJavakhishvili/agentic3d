import { readFileSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { evaluate } from '../../../src/scene.js'
import { traceImage } from '../../../src/tracer.js'
import { pixelDifference } from '../../../src/metrics.js'
import { reviewPair } from '../../../src/render-review.js'

const frame = evaluate(
  JSON.parse(readFileSync(new URL('./agentic3d/scene.json', import.meta.url), 'utf8')),
)
const base = {
  width: 1024,
  height: 1024,
  backend: 'metal',
  toneMapping: 'filmic',
  denoise: true,
} as const
const reference = await traceImage(frame, {
  ...base,
  samples: 512,
  sampleSeed: 65535,
  sampler: 'random',
})
const target = PNG.sync.read(reference.png)
const entries = []
for (const sampler of ['random', 'progressive'] as const) {
  const { png, diagnostics } = await traceImage(frame, { ...base, samples: 64, sampler, sampleSeed: 0 })
  const { mse, psnrDb } = pixelDifference(PNG.sync.read(png), target)
  entries.push({ label: sampler, png })
  console.log({ sampler, mse, psnrDb, renderMs: JSON.parse(diagnostics).renderMs })
}
const { html } = reviewPair(entries[0], entries[1])
writeFileSync(new URL('../../../../Pip sampling.html', import.meta.url), html)
