import { readFileSync, writeFileSync } from 'node:fs'
import { traceMetered } from '../../src/metering.js'
import { evaluate } from '../../src/scene.js'
import { traceImage } from '../../src/tracer.js'
import { reviewPair } from '../../src/render-review.js'

const cases = [
  {
    title: 'Pip',
    path: 'benchmarks/pip/round6/agentic3d/scene.json',
    exclude: ['part1', 'part2', 'part3'],
  },
  { title: 'Lamp', path: 'examples/assembly.json' },
  { title: 'Allegra', width: 1536, path: 'examples/allegra.json' },
  { title: 'Carriage', width: 2048, path: 'examples/carriage.json' },
]
const backend = process.argv.includes('--cpu') ? 'cpu' : 'metal'
const results = []
for (const { title, path, exclude, width = 1024 } of cases) {
  const frame = evaluate(JSON.parse(readFileSync(path, 'utf8')))
  const objects = exclude
    ? Object.keys(frame.model.objects).filter((key) => !exclude.includes(key))
    : undefined
  const settings = {
    backend,
    width,
    height: 1024,
    samples: 64,
    denoise: true,
    sampler: 'progressive',
    toneMapping: 'filmic',
  } as const
  const { png: before } = await traceImage(frame, settings)
  const { png, baseline, metrics, exposure } = await traceMetered(frame, settings, { objects })
  const pair = reviewPair(
    { label: 'Original exposure', png: before },
    { label: 'Metered exposure', png },
  )
  const out = (ext: string) => new URL('../../../' + title + ' exposure.' + ext, import.meta.url)
  writeFileSync(out('html'), pair.html)
  writeFileSync(out('png'), png)
  writeFileSync(out('json'), JSON.stringify({ ...frame.scene, exposure }))
  results.push({
    title,
    backend,
    width,
    original: frame.scene.exposure,
    exposure,
    baseline,
    metrics,
    images: pair.hashes,
  })
}
console.log(JSON.stringify(results, null, 2))
