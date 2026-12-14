import { readFileSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { describeBoundaries } from '../../../src/boundaries.js'
import { evaluate, patch } from '../../../src/scene.js'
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
if (!process.argv.includes('--compare')) {
  writeFileSync(new URL('../../../../Pip sampling.html', import.meta.url), html)
} else {
  const vertices = describeBoundaries(frame.scene.assets.coin).loops.map((loop) => loop.vertex)
  const closed = evaluate(patch(frame.scene, { capBoundaries: { coin: vertices } }))
  const repair = await traceImage(closed, {
    ...base,
    samples: 64,
    sampler: 'progressive',
    sampleSeed: 0,
  })
  const blender = readFileSync(new URL('./blender/result.png', import.meta.url))
  for (const [name, png] of [
    ['renderer follow-up', entries[1].png],
    ['closed pedestal', repair.png],
  ] as const) {
    const pair = reviewPair(
      { label: 'Agentic3D · ' + name, png },
      { label: 'Blender · round four', png: blender },
    )
    const out = (suffix: string) => new URL('../../../../Pip ' + name + suffix, import.meta.url)
    writeFileSync(out('.html'), pair.html)
    const sheet = new PNG({ width: base.width * 2, height: base.height })
    for (const [i, image] of [png, blender].entries())
      PNG.bitblt(PNG.sync.read(image), sheet, 0, 0, base.width, base.height, i * base.width, 0)
    writeFileSync(out('.png'), PNG.sync.write(sheet))
  }
}
