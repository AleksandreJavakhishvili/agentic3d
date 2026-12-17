// AGENTIC3D_BASELINE=/absolute/path/to/old node benchmarks/cost/metal-reuse.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { binary } from '../native-cli.mjs'
import { withMcp, recordCalls } from './client.mjs'
const example = (name) =>
  JSON.parse(readFileSync(new URL('../../examples/' + name + '.json', import.meta.url)))
const baseline = process.env.AGENTIC3D_BASELINE
assert.ok(baseline, 'Specify AGENTIC3D_BASELINE')
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const trial = async (command, prior) =>
  withMcp(
    [],
    async (client) => {
      const call = recordCalls(client).call
      const { revision } = await call('replace', {
        scene: example('allegra'),
        base: 1,
        label: 'Study',
        select: [],
      })
      const args = {
        ...example('band-variants'),
        revision,
        backend: 'metal',
        width: 192,
        height: 128,
        samples: 8,
        inline: false,
      }
      const rows = []
      let png
      for (let i = 0; i < 6; i++) {
        const start = performance.now()
        const result = await call('render', args)
        rows.push({ ms: performance.now() - start, builds: result.bvhBuilds })
        assert.equal(result.nativeTraces, 6)
        assert.equal(result.bvhBuilds, prior ? 6 : i === 0 ? 1 : 0)
        const files = result.shots.map((s) => hash(s.png))
        assert.equal(new Set(files).size, 6)
        png ??= files
        assert.deepEqual(files, png)
      }
      return { rows, png }
    },
    command,
  )
const report = { device: cpus()[0].model, prior: [], current: [] }
for (const mode of ['prior', 'current', 'current', 'prior']) {
  const prior = mode === 'prior'
  const { png, rows } = await trial(prior ? baseline : binary, prior)
  report.png ??= png
  assert.deepEqual(png, report.png)
  report[mode].push(rows)
}
for (const key of ['prior', 'current']) {
  const ms = report[key].flatMap((rows) => rows.slice(1).map((r) => r.ms)).sort((a, b) => a - b)
  report[key + 'WarmMedianMs'] = (ms[4] + ms[5]) / 2
}
console.log(JSON.stringify(report, null, 2))
