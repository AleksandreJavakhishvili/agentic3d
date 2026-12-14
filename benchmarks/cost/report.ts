import { readFileSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { reviewPair } from '../../src/render-review.js'
import { folder, settings } from './prepare.js'

const bytes = readFileSync(join(folder, 'frame.bin'))
const results = []
for (const backend of ['metal', 'cpu']) {
  const entries = ['agentic', 'cycles'].map((name) => {
    const prefix = join(folder, name + '-' + backend)
    const png = readFileSync(prefix + '.png')
    const record = JSON.parse(readFileSync(prefix + '.json', 'utf8'))
    const medianMs = [...record.runsMs].sort((a, b) => a - b)[1]
    if (record.runsMs.length !== 3 || !Number.isFinite(medianMs)) throw Error('Expected three trials')
    return { label: name, png, stats: { ...record, medianMs } }
  })
  const { html, hashes } = reviewPair(entries[0], entries[1])
  writeFileSync(join(folder, backend + '.html'), html)
  results.push({ backend, agentic: entries[0].stats, cycles: entries[1].stats, hashes })
}
console.log(
  JSON.stringify(
    {
      cpu: cpus()[0].model,
      triangles: bytes.readUInt32LE(),
      frameHash: createHash('sha256').update(bytes).digest('hex'),
      agenticSettings: settings,
      results,
    },
    null,
    2,
  ),
)
