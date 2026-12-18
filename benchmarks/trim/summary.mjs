import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const read = (name) => readFileSync(new URL(name, import.meta.url))
const rounds = ['initial', 'repeat', 'third'].map((name) => JSON.parse(read(name + '.json')))
const all = rounds.flat()
assert.equal(new Set(all.map((r) => r.model)).size, 1)
for (const rows of rounds) {
  assert.deepEqual(
    rows.map((r) => r.build),
    ['prior', 'candidate', 'candidate', 'prior'],
  )
  for (const row of rows) {
    assert.equal(row.input + row.output, row.total)
    assert.equal(row.input - row.cached, row.uncached)
    assert.equal(row.failures.includes('time'), row.elapsedMs > 180000)
    assert.equal(row.failures.includes('calls'), row.commands.length > 12)
  }
}
for (const [i, name] of ['prior1', 'candidate', 'candidate', 'prior2'].entries()) {
  assert.equal(
    createHash('sha256')
      .update(read(name + '.png'))
      .digest('hex'),
    rounds[0][i].png,
  )
}
function median(values) {
  const sorted = values.toSorted((a, b) => a - b)
  const i = sorted.length >> 1
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2
}
for (const group of [rounds[0], all]) {
  for (const build of ['prior', 'candidate']) {
    const rows = group.filter((r) => r.build === build)
    const passed = rows.filter((r) => !r.failures.length)
    const technical = rows.filter((r) => r.failures.every((f) => f === 'time'))
    const total = rows.reduce((s, r) => s + r.total, 0)
    console.log({
      build,
      attempts: rows.length,
      passed: passed.length,
      technical: technical.length,
      total,
      medianTokens: median(rows.map((r) => r.total)),
      medianMs: rows.every((r) => r.maxGapMs < 180000) ? median(rows.map((r) => r.elapsedMs)) : null,
      tokensPerPass: passed.length ? total / passed.length : null,
    })
  }
}
