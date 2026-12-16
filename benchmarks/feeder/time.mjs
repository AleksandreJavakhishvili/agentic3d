// Same process, warm SDK. Include file I/O and verification in each generator.
import { performance } from 'node:perf_hooks'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const times = { trial: [], repeat: [] }
const originalLog = console.log
const reference = readFileSync(new URL('trial/result.glb', import.meta.url))
try {
  console.log = () => {}
  for (let i = 0; i <= 12; i++) {
    const runs = Object.keys(times)
    if (i % 2) runs.reverse()
    for (const name of runs) {
      const start = performance.now()
      await import(`./${name}/generate.mjs?run=${i}`)
      const ms = performance.now() - start
      if (i) times[name].push(ms)
      assert.deepEqual(readFileSync(new URL(name + '/result.glb', import.meta.url)), reference)
    }
  }
} finally {
  console.log = originalLog
}
for (const [name, samples] of Object.entries(times)) {
  const sorted = samples.slice().sort((a, b) => a - b)
  console.log(name, (sorted[5] + sorted[6]) / 2, 'ms median')
}
