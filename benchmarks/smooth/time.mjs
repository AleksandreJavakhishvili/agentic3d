// Alternate first position within each frame pair to reduce warm-cache bias.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { run } from '../native-cli.mjs'
const home = mkdtempSync(join(tmpdir(), 'smooth-time-'))
const rows = []
try {
  const scene = JSON.parse(readFileSync(new URL('../hop/scene.json', import.meta.url)))
  run(home, 'replace', { base: 1, label: 'Timing', scene })
  const sampling = process.env.COMPARE_SAMPLERS === '1'
  const modes = sampling ? ['paired', 'split'] : ['smooth', 'diffuse']
  const [candidate, baseline] = modes
  for (let i = -1; i < 30; i++) {
    const pair = {}
    for (const mode of modes.reverse()) {
      const start = performance.now()
      const receipt = run(home, 'render', {
        width: 320,
        height: 240,
        samples: 16,
        sampler: sampling ? mode : 'split',
        sampleSeed: 37,
        time: Math.max(i, 0) / 30,
        backend: 'cpu',
        denoise: sampling ? false : mode,
      })
      pair[mode] = performance.now() - start
      if (receipt[sampling ? 'sampler' : 'denoise'] !== mode) throw Error('Unexpected mode')
    }
    if (i >= 0) rows.push(pair)
  }
  const median = (values) => {
    values.sort((a, b) => a - b)
    return (values[14] + values[15]) / 2
  }
  const medianMs = Object.fromEntries(modes.map((name) => [name, median(rows.map((r) => r[name]))]))
  console.log(
    JSON.stringify(
      { medianMs, pairedDeltaMs: median(rows.map((r) => r[candidate] - r[baseline])), rows },
      null,
      2,
    ),
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
