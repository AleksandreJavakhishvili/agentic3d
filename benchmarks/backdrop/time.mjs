// Time the complete CLI call, including workspace read and PNG write.
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { binary, run } from '../native-cli.mjs'
const previous = process.env.AGENTIC3D_BASELINE
if (!previous) throw Error('Set AGENTIC3D_BASELINE')
const dial = process.env.COMPARE_DIAL
const scene = JSON.parse(
  readFileSync(
    new URL(dial ? '../dial/run-3/revised.json' : '../rover/agentic3d-2/revised.json', import.meta.url),
  ),
)
const size = dial ? 384 : 512
const home = mkdtempSync(join(tmpdir(), 'studio-time-'))
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b)
  return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
}
try {
  run(home, 'replace', { base: 1, scene, label: 'Timing' })
  const rows = []
  const backend = process.env.BACKEND || 'cpu'
  for (let i = -1; i < 8; i++) {
    const row = {}
    for (const name of i % 2 ? ['studio', 'previous'] : ['previous', 'studio']) {
      const start = performance.now()
      run(
        home,
        'render',
        {
          width: size,
          height: size,
          samples: dial ? 16 : 32,
          sampler: 'paired',
          sampleSeed: Math.max(0, i),
          backend,
          denoise: 'studio',
        },
        name === 'studio' ? binary : previous,
      )
      row[name] = performance.now() - start
    }
    if (i >= 0) rows.push(row)
  }
  const previousMs = median(rows.map((r) => r.previous))
  const studioMs = median(rows.map((r) => r.studio))
  console.log(
    JSON.stringify(
      {
        backend,
        previousMs,
        studioMs,
        pairedDeltaMs: median(rows.map((r) => r.studio - r.previous)),
        rows,
      },
      null,
      2,
    ),
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
