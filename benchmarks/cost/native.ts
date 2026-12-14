import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { prepare, folder, settings } from './prepare.js'
import { traceImage } from '../../src/tracer.js'
const frame = prepare()
for (const backend of ['metal', 'cpu'] as const) {
  const runsMs: number[] = []
  for (let i = 0; i < 4; i++) {
    const start = performance.now()
    const result = await traceImage(frame, { ...settings, backend })
    writeFileSync(join(folder, 'agentic-' + backend + '.png'), result.png)
    runsMs.push(performance.now() - start)
  }
  const warmupMs = runsMs.shift()
  writeFileSync(
    join(folder, 'agentic-' + backend + '.json'),
    JSON.stringify({ backend, warmupMs, runsMs }),
  )
}
