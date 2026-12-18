// Three-way timing. Each method occupies each position twice.
import { run } from '../native-cli.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const home = mkdtempSync(join(tmpdir(), 'edge-time-'))
const scene = JSON.parse(readFileSync(new URL('../dial/run-3/revised.json', import.meta.url)))
const methods = ['fixed16', 'edges', 'fixed32']
const backend = process.env.BACKEND || 'cpu'
const rows = []
try {
  run(home, 'replace', { base: 1, scene, label: 'Clock' })
  for (let i = -1; i < 6; i++) {
    const row = {}
    const order = methods.slice(i % 3).concat(methods.slice(0, i % 3))
    for (const key of i >= 3 ? order.reverse() : order) {
      const start = performance.now()
      const { sampling } = run(home, 'render', {
        width: 384,
        height: 384,
        samples: key === 'fixed16' ? 16 : 32,
        adaptive: key === 'edges' ? 'edges' : false,
        sampler: 'paired',
        denoise: 'studio',
        sampleSeed: Math.max(i, 0),
        backend,
      })
      row[key] = { ms: performance.now() - start, mean: sampling.mean }
    }
    if (i >= 0) rows.push(row)
  }
  const medians = Object.fromEntries(
    methods.map((key) => {
      const sorted = rows.map((row) => row[key].ms).sort((a, b) => a - b)
      return [key, (sorted[2] + sorted[3]) / 2]
    }),
  )
  console.log(JSON.stringify({ backend, medians, rows }, null, 2))
} finally {
  rmSync(home, { recursive: true, force: true })
}
