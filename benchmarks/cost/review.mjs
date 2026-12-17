// node benchmarks/cost/review.mjs [output.html]
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../native-cli.mjs'

const scene = JSON.parse(readFileSync(new URL('../../examples/allegra.json', import.meta.url)))
const quality = {
  width: 240,
  height: 160,
  samples: 24,
  sampler: 'progressive',
  denoise: 'robust',
  toneMapping: 'filmic',
}
const product = { review: true, turntableSeconds: 8 }
const times = { reuse: [], render: [] }
const order = Object.keys(times)
let hashes
for (let i = 0; i < 4; i++) {
  for (const mode of order) {
    const home = mkdtempSync(join(tmpdir(), 'review-'))
    try {
      const { revision } = run(home, 'replace', { base: 1, label: 'Allegra', scene, select: [] })
      const { renderId } = run(home, 'render', quality)
      const deliver = mode === 'reuse' ? { product } : { product, ...quality }
      const start = performance.now()
      const result = run(home, 'replace', {
        base: revision,
        scene: { renderId },
        label: 'Approved',
        deliver,
        select: [],
      })
      times[mode].push(performance.now() - start)
      assert.equal(result.reusedRenderId, mode === 'reuse' ? renderId : undefined)
      const manifest = JSON.parse(readFileSync(result.manifest))
      assert.equal(manifest.review, 'review.html')
      hashes ??= manifest.sha256
      assert.deepEqual(manifest.sha256, hashes)
      if (process.argv[2] && !i && mode === 'reuse') copyFileSync(result.review, process.argv[2])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
  order.reverse()
}
console.log(JSON.stringify({ quality, product, times, hashes }, null, 2))
