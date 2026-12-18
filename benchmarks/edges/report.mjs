// Join the reference comparisons by fixture, backend and seed. Ignore timing
// from image generation; the alternating CLI timing trial is independent.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const read = (name) => readFileSync(join(process.argv[2], name), 'utf8')
const key = (name, backend, seed) => [name, backend, seed].join('/')
const counts = new Map()
for (const backend of ['cpu', 'metal']) {
  for (const line of read('edges-' + backend)
    .trim()
    .split('\n')) {
    const [name, seed, mode, , mean] = line.split(' ')
    if (mode === 'edges') counts.set(key(name, backend, seed), Number(mean))
  }
}
const rows = new Map()
for (const mode of ['edges', 'fixed17', 'full']) {
  for (const r of JSON.parse(read(mode + '.json'))) {
    const { name, backend, seed } = r
    if (typeof seed !== 'number') continue
    const id = key(name, backend, seed)
    const mean = counts.get(id)
    assert.ok(mean >= 16 && mean <= 32, id)
    const row = rows.get(id) ?? { name, backend, seed, mean }
    for (const area of ['all', 'edge', 'dialEdge', 'contact', 'gold', 'housing']) {
      if (!r.studio[area]) continue
      const metrics = (row[area] ??= { fixed16: r.studio[area].rmse })
      assert.equal(metrics.fixed16, r.studio[area].rmse)
      metrics[mode] = r[mode][area].rmse
    }
    rows.set(id, row)
  }
}
assert.equal(rows.size, 48)
const results = [...rows.values()]
for (const area of ['edge', 'all', 'contact', 'dialEdge', 'gold', 'housing']) {
  for (const mode of ['fixed16', 'fixed17', 'full']) {
    const delta = results.filter((r) => r[area]).map((r) => 100 * (1 - r[area].edges / r[area][mode]))
    assert.ok(delta.every(Number.isFinite))
    console.error(
      area,
      mode,
      delta.filter((d) => d > 0).length,
      delta.length,
      Math.min(...delta).toFixed(2),
      Math.max(...delta).toFixed(2),
    )
  }
}
console.log(JSON.stringify(results, null, 2))
