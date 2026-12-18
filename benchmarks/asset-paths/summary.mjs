import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const rows = [1, 2].flatMap((i) => {
  const round = JSON.parse(readFileSync(new URL('trial' + i + '.json', import.meta.url)))
  assert.deepEqual(
    round.map((r) => r.build),
    ['prior', 'current', 'current', 'prior'],
  )
  return round
})
assert.equal(new Set(rows.map((r) => r.model)).size, 1)
for (const r of rows) {
  assert.equal(r.total, r.input + r.output)
  assert.equal(r.input, r.cached + r.uncached)
  assert.equal(r.total, r.turnTokens[0] + r.turnTokens[1])
  assert.equal(r.elapsedMs, r.turnMs[0] + r.turnMs[1])
  if (!r.failures.length) {
    assert.ok(r.turnMs[0] <= 120000 && r.turnMs[1] <= 90000)
    assert.ok(r.split <= 8 && r.commands.length - r.split <= 6)
    assert.equal(r.artifacts.length, 2)
    assert.notEqual(r.artifacts[0]['render.png'], r.artifacts[1]['render.png'])
    assert.deepEqual(r.artifacts, rows.find((x) => !x.failures.length).artifacts)
  }
}
for (const build of ['prior', 'current']) {
  const runs = rows.filter((r) => r.build === build)
  const passes = runs.filter((r) => !r.failures.length)
  const median = (key) => {
    const values = passes.map((r) => r[key]).sort((a, b) => a - b)
    return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2
  }
  console.log(build, {
    passes: passes.length,
    retries: runs.flatMap((r) => r.commands).filter((s) => !s.endsWith(' 0')).length,
    perPass: runs.reduce((a, r) => a + r.total, 0) / passes.length,
    ...Object.fromEntries(
      ['total', 'uncached', 'output', 'calls', 'elapsedMs'].map((k) => [k, median(k)]),
    ),
  })
}
