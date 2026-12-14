import { cpus } from 'node:os'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { evaluate } from '../src/scene.js'
import { traceImage } from '../src/tracer.js'
import { pixelDifference } from '../src/metrics.js'
import { reviewPair } from '../src/render-review.js'
import { exportDirectory } from '../src/workspace.js'
import brass from '../examples/metal-study.json' with { type: 'json' }
import allegra from '../examples/allegra.json' with { type: 'json' }

const settings = { sampler: 'progressive' as const, samples: 16 }
const reference = { ...settings, samples: 256, sampleSeed: 65535 }
const output = await exportDirectory()
const results = []
for (const [name, input, width, height] of [
  ['brass', brass, 384, 160],
  ['ring', allegra, 224, 224],
] as const) {
  const frame = evaluate(input)
  const entries = []
  const runs = []
  for (const backend of ['metal', 'cpu'] as const) {
    const options = { width, height, backend }
    const { png } = await traceImage(frame, { ...options, ...reference })
    const target = PNG.sync.read(png)
    const errors = []
    const renderMs: number[] = []
    for (let sampleSeed = 0; sampleSeed < 5; sampleSeed++) {
      const shot = await traceImage(frame, { ...options, ...settings, sampleSeed })
      renderMs.push(JSON.parse(shot.diagnostics).renderMs)
      errors.push(pixelDifference(PNG.sync.read(shot.png), target).mse)
    }
    runs.push({ backend, renderMs, errors, meanMse: errors.reduce((a, b) => a + b) / errors.length })
    entries.push({ label: backend, png })
  }
  const { html, metrics, hashes } = reviewPair(entries[0], entries[1])
  await writeFile(join(output, name + '.html'), html)
  results.push({ name, width, height, referenceHashes: hashes, backendMse: metrics.mse, runs })
}
console.error('Comparison pages saved in', output)
console.log(JSON.stringify({ cpu: cpus()[0]?.model, settings, reference, results }, null, 2))
