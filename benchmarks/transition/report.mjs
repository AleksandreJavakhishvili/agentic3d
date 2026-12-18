import { cases, dial } from '../gloss/scenes.mjs'
import { path, load, score } from '../gloss/metrics.mjs'
import assert from 'node:assert/strict'
assert.ok(dial, 'Set COMPARE_DIAL=1')
const rows = []
for (const name of Object.keys(cases)) {
  const ref = load(path(name, 'cpu', 'reference', 7431))
  for (const backend of process.env.BACKEND ? [process.env.BACKEND] : ['metal', 'cpu']) {
    for (const seed of [0, 89]) {
      const values = {}
      const measure = (mode) => {
        const m = score(ref, load(path(name, backend, mode, seed)), ref, name)
        return Object.fromEntries(
          ['all', 'edge', 'housing', 'dialEdge', 'contact', 'gold']
            .filter((k) => m[k])
            .map((k) => [k, m[k].rmse]),
        )
      }
      values.s16 = measure('studio')
      for (const n of process.argv.length > 2
        ? process.argv.slice(2)
        : backend === 'cpu'
          ? [17, 24, 32]
          : [17, 24, 32, 48, 64]) {
        for (const tag of ['old', 'new']) values[tag + n] = measure(tag + n)
      }
      rows.push({ name, backend, seed, ...values })
    }
  }
}
console.log(JSON.stringify(rows, null, 2))
